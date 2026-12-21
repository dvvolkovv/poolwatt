// Выгрузки хаба прямо в каталог: то, ради чего адаптер и писался.
//
// Каждая из трёх выгрузок — суточный pull из требований ТЗ. Журнал пишет сам
// транспорт, поэтому здесь остаётся только перевод и приём; что не перевелось,
// возвращается перечнем причин, а не теряется молча.
//
// Повторы разрешены: выгрузка ничего не меняет на станции. Команды — нет, и за
// этим следит сам транспорт.
//
// **Станции и состояния принимаются частями.** Хаб отдаёт весь каталог одним
// телом (постраничного обхода в OICP 2.3 нет), и миллион точек не становится
// строкой JavaScript вовсе — замер 20 декабря. Поэтому тело читается потоком
// (`streamFromHub`), записи копятся пачками по `BATCH_SIZE`, а станции, которых
// в выгрузке не оказалось, снимает **одна уборка после полного потока**
// (`sweepCatalogue`). Два правила, без которых приём частями опасен:
//
//   * **Оборванный поток каталог не сокращает.** Уборки нет ни после обрыва, ни
//     при нуле принятых записей: хаб мог оборваться на первом операторе, и
//     уборка по такому прогону сняла бы всё остальное.
//   * **Точки внутри станции подметает только общая уборка.** Точки одной
//     станции лежат в потоке не подряд, поэтому приём пачки идёт с
//     `sweepEvses: false`; иначе вторая пачка снимала бы точки первой.

import { assertHubRoamingOpen } from "@/lib/exchange/gates";

import {
  type CatalogueParty,
  type CatalogueSweep,
  type PartyCache,
  UnknownEvseError,
  applyCatalogueBatch,
  applyEvsePricing,
  applyEvseStatus,
  sweepCatalogue,
  upsertTariff,
} from "../catalogue";
import { type ClientDeps, postToHub } from "./client";
import { evseDataRecordsOf, evsePricingOf, evseStatusRecordsOf, pricingProductDataOf } from "./envelope";
import { statusOf, toCatalogue } from "./evse-data";
import { providerIdOf } from "./endpoints";
import { evseTariffIds, toTariffs } from "./pricing";
import { streamFromHub } from "./stream";
import type { StreamedRecord } from "./json-stream";
import type { OicpEvseDataRecord, OicpEvseStatusRecord } from "./types";

type Env = Record<string, string | undefined>;

/** Записей в пачке приёма. Пачка — цена одного обращения к базе, не больше. */
const BATCH_SIZE = 5_000;

/**
 * Сколько записей можно придержать в ожидании `OperatorID`. В OICP сторона
 * лежит в обёртке `OperatorEvseData`, и хаб вправе прислать её имя **после**
 * массива записей. Такие записи придерживаются — но не бесконечно: иначе
 * обёртка с миллионом записей и именем в конце вернула бы нас к тому же
 * гигабайту в памяти.
 */
const UNNAMED_RECORDS_LIMIT = 20_000;

/** Сколько причин и разъёмов показывать в ответе: перечень на миллион не нужен. */
const SAMPLE_LIMIT = 100;

export type CatalogueSyncResult = {
  /** Стороны, встреченные в выгрузке, и сколько станций принято у каждой. */
  parties: { party: CatalogueParty; locations: number; evses: number }[];
  /** Записей принято из потока. */
  records: number;
  skipped: { evseId: string; reason: string }[];
  skippedTotal: number;
  unknownPlugs: { evseId: string; plugs: string[] }[];
  unknownPlugsTotal: number;
  /** Что сняла уборка после полного прогона. Ноль при обрыве и пустой выгрузке. */
  swept: CatalogueSweep;
  bodyBytes: number;
};

/** Полная суточная выгрузка станций — потоком, пачками, с уборкой в конце. */
export async function pullCatalogue(
  input: { hubId: string; retries?: number; batchSize?: number; unnamedLimit?: number },
  env: Env = process.env,
  deps: ClientDeps = {},
): Promise<CatalogueSyncResult> {
  assertHubRoamingOpen(env);

  const batchSize = input.batchSize ?? BATCH_SIZE;
  const unnamedLimit = input.unnamedLimit ?? UNNAMED_RECORDS_LIMIT;
  // Время до первой записи: по нему уборка отличает подтверждённое прогоном от
  // того, чего хаб больше не отдаёт.
  const startedAt = new Date();

  const parties = new Map<string, { party: CatalogueParty; locations: number; evses: number }>();
  // Сторона запрашивается раз на прогон, а не раз на станцию.
  const partyCache: PartyCache = new Map();
  const skipped: { evseId: string; reason: string }[] = [];
  const unknownPlugs: { evseId: string; plugs: string[] }[] = [];
  let skippedTotal = 0;
  let unknownPlugsTotal = 0;

  let batch: StreamedRecord[] = [];
  let held: StreamedRecord[] = [];

  const applyBatch = async (records: readonly OicpEvseDataRecord[]) => {
    if (records.length === 0) return;
    const catalogue = toCatalogue(records, { hubId: input.hubId });

    skippedTotal += catalogue.skipped.length;
    for (const item of catalogue.skipped) {
      if (skipped.length < SAMPLE_LIMIT) skipped.push(item);
    }
    unknownPlugsTotal += catalogue.unknownPlugs.length;
    for (const item of catalogue.unknownPlugs) {
      if (unknownPlugs.length < SAMPLE_LIMIT) unknownPlugs.push(item);
    }

    for (const group of catalogue.groups) {
      const key = `${group.party.countryCode}-${group.party.partyId}`;
      const seen = parties.get(key) ?? { party: group.party, locations: 0, evses: 0 };
      const applied = await applyCatalogueBatch(
        { hubId: input.hubId, party: group.party, locations: group.locations },
        env,
        undefined,
        { sweepEvses: false, partyCache },
      );
      seen.locations += applied.locations;
      seen.evses += applied.evses;
      parties.set(key, seen);
    }
  };

  /**
   * Принять накопленное. Записи, у чьей обёртки имени стороны ещё нет,
   * откладываются: ссылка на обёртку живая, и к концу потока имя в ней
   * появится. Последняя пачка (`final`) принимает и отложенное — там, где имени
   * так и не нашлось, запись честно уходит в `skipped` с причиной.
   */
  const flush = async (final: boolean) => {
    const pending = [...held, ...batch];
    batch = [];
    held = [];

    const ready: OicpEvseDataRecord[] = [];
    for (const entry of pending) {
      const record = withOperator(entry);
      if (!final && !namedParty(record)) {
        held.push(entry);
        continue;
      }
      ready.push(record);
    }

    if (held.length > unnamedLimit) {
      throw new Error(
        `Хаб прислал ${held.length} записей раньше OperatorID обёртки: выгрузка потоком не разбирается, ` +
          "сторону назвать нечем",
      );
    }

    await applyBatch(ready);
  };

  const result = await streamFromHub(
    {
      hubId: input.hubId,
      module: "Locations",
      action: "pullEvseData",
      endpoint: "pullEvseData",
      body: {
        ProviderID: providerIdOf(env),
        GeoCoordinatesResponseFormat: "DecimalDegree",
      },
      retries: input.retries ?? 2,
      paths: [
        ["EvseData", "OperatorEvseData", "*", "EvseDataRecord"],
        ["EvseData", "EvseDataRecord"],
      ],
      onRecord: async (record) => {
        batch.push(record);
        if (batch.length >= batchSize) await flush(false);
      },
    },
    env,
    deps,
  );

  await flush(true);

  // Форма ответа важнее его пустоты: тело без нужного ключа — это отказ
  // разбора, а не «станций нет». Конверт после потока пуст, и прежняя проверка
  // работает по нему как раньше.
  if (result.records === 0) evseDataRecordsOf(result.envelope);

  const swept =
    result.records > 0
      ? await sweepCatalogue({ hubId: input.hubId, since: startedAt }, env)
      : { locations: 0, evses: 0, connectors: 0 };

  return {
    parties: [...parties.values()],
    records: result.records,
    skipped,
    skippedTotal,
    unknownPlugs,
    unknownPlugsTotal,
    swept,
    bodyBytes: result.bodyBytes,
  };
}

/** Сторона записи: своё поле главнее обёртки — то же правило, что в `envelope.ts`. */
function withOperator(entry: StreamedRecord): OicpEvseDataRecord {
  const record = (entry.value ?? {}) as OicpEvseDataRecord;
  const parent = entry.parent ?? {};
  return {
    OperatorID: parent.OperatorID as string | undefined,
    OperatorName: parent.OperatorName as string | undefined,
    ...record,
  };
}

function namedParty(record: OicpEvseDataRecord): boolean {
  return typeof record.OperatorID === "string" && record.OperatorID.trim() !== "";
}

export type StatusSyncResult = {
  applied: number;
  /** Статус точки, которой нет в каталоге: push обогнал выгрузку. */
  unknownEvses: string[];
  unknownTotal: number;
  /** Состояния, которые хаб назвал словом, нам неизвестным. */
  notes: { evseId: string; note: string }[];
  notesTotal: number;
  bodyBytes: number;
};

/**
 * Состояния точек — тоже потоком: их в ответе столько же, сколько точек в
 * каталоге, то есть до миллиона. Уборки здесь нет вовсе: состояние применяется
 * к точке по одному, а точка, которой в каталоге нет, — это не повод её завести
 * (у неё не будет ни адреса, ни разъёмов) и не повод снять.
 */
export async function pullStatuses(
  input: { hubId: string; retries?: number },
  env: Env = process.env,
  deps: ClientDeps = {},
): Promise<StatusSyncResult> {
  assertHubRoamingOpen(env);

  const at = new Date();
  const out: StatusSyncResult = {
    applied: 0,
    unknownEvses: [],
    unknownTotal: 0,
    notes: [],
    notesTotal: 0,
    bodyBytes: 0,
  };

  const result = await streamFromHub(
    {
      hubId: input.hubId,
      module: "Locations",
      action: "pullEvseStatus",
      endpoint: "pullEvseStatus",
      body: { ProviderID: providerIdOf(env) },
      retries: input.retries ?? 2,
      paths: [
        ["EvseStatuses", "OperatorEvseStatus", "*", "EvseStatusRecord"],
        ["EvseStatuses", "EvseStatusRecord"],
      ],
      onRecord: async (streamed) => {
        let update;
        try {
          update = statusOf(streamed.value as OicpEvseStatusRecord);
        } catch {
          return;
        }
        if (update.note) {
          out.notesTotal += 1;
          if (out.notes.length < SAMPLE_LIMIT) {
            out.notes.push({ evseId: update.evseId, note: update.note });
          }
        }

        try {
          await applyEvseStatus(
            { hubId: input.hubId, evseId: update.evseId, status: update.status, at },
            env,
          );
          out.applied += 1;
        } catch (error) {
          if (error instanceof UnknownEvseError) {
            out.unknownTotal += 1;
            if (out.unknownEvses.length < SAMPLE_LIMIT) out.unknownEvses.push(update.evseId);
            return;
          }
          throw error;
        }
      },
    },
    env,
    deps,
  );

  if (result.records === 0) evseStatusRecordsOf(result.envelope);
  out.bodyBytes = result.bodyBytes;
  return out;
}

export type PricingSyncResult = {
  tariffs: number;
  rejected: { tariffId: string; reason: string }[];
  /** Точки, которым цены привязать не к чему. */
  unknownEvses: string[];
  connectors: number;
};

/**
 * Цены: сначала продукты оператора, потом их привязка к точкам. Порядок важен —
 * привязать разъём к тарифу, которого в каталоге ещё нет, значит обещать
 * расчёт, которого не будет.
 */
export async function pullPricing(
  input: { hubId: string; retries?: number },
  env: Env = process.env,
  deps: ClientDeps = {},
): Promise<PricingSyncResult> {
  assertHubRoamingOpen(env);

  const providerId = providerIdOf(env);
  const out: PricingSyncResult = { tariffs: 0, rejected: [], unknownEvses: [], connectors: 0 };

  const products = await postToHub(
    {
      hubId: input.hubId,
      module: "Tariffs",
      action: "pullPricingProductData",
      endpoint: "pullPricingProductData",
      body: { ProviderID: providerId },
      retries: input.retries ?? 2,
    },
    env,
    deps,
  );

  for (const data of pricingProductDataOf(products.body)) {
    const parsed = toTariffs(data, { hubId: input.hubId });
    out.rejected.push(...parsed.rejected);
    for (const tariff of parsed.tariffs) {
      await upsertTariff(tariff, parsed.party, env);
      out.tariffs += 1;
    }
  }

  const pricing = await postToHub(
    {
      hubId: input.hubId,
      module: "Tariffs",
      action: "pullEvsePricing",
      endpoint: "pullEvsePricing",
      body: { ProviderID: providerId },
      retries: input.retries ?? 2,
    },
    env,
    deps,
  );

  for (const link of evseTariffIds(evsePricingOf(pricing.body))) {
    try {
      out.connectors += await applyEvsePricing(
        { hubId: input.hubId, evseId: link.evseId, tariffIds: link.tariffIds },
        env,
      );
    } catch (error) {
      if (error instanceof UnknownEvseError) {
        out.unknownEvses.push(link.evseId);
        continue;
      }
      throw error;
    }
  }

  return out;
}
