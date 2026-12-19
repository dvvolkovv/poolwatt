// Выгрузки хаба прямо в каталог: то, ради чего адаптер и писался.
//
// Каждая из трёх выгрузок — суточный pull из требований ТЗ. Журнал пишет сам
// транспорт, поэтому здесь остаётся только перевод и приём; что не перевелось,
// возвращается перечнем причин, а не теряется молча.
//
// Повторы разрешены: выгрузка ничего не меняет на станции. Команды — нет, и за
// этим следит сам транспорт.

import { assertHubRoamingOpen } from "@/lib/exchange/gates";

import {
  type CatalogueParty,
  type SyncResult,
  UnknownEvseError,
  applyEvsePricing,
  applyEvseStatus,
  syncLocations,
  upsertTariff,
} from "../catalogue";
import { type ClientDeps, postToHub } from "./client";
import { evseDataRecordsOf, evsePricingOf, evseStatusRecordsOf, pricingProductDataOf } from "./envelope";
import { statusOf, toCatalogue } from "./evse-data";
import { providerIdOf } from "./endpoints";
import { evseTariffIds, toTariffs } from "./pricing";

type Env = Record<string, string | undefined>;

export type CatalogueSyncResult = {
  parties: { party: CatalogueParty; result: SyncResult }[];
  skipped: { evseId: string; reason: string }[];
  unknownPlugs: { evseId: string; plugs: string[] }[];
};

/** Полная суточная выгрузка станций. */
export async function pullCatalogue(
  input: { hubId: string; retries?: number },
  env: Env = process.env,
  deps: ClientDeps = {},
): Promise<CatalogueSyncResult> {
  assertHubRoamingOpen(env);

  const response = await postToHub(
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
    },
    env,
    deps,
  );

  const catalogue = toCatalogue(evseDataRecordsOf(response.body), { hubId: input.hubId });
  const parties: { party: CatalogueParty; result: SyncResult }[] = [];

  for (const group of catalogue.groups) {
    // Пустую выгрузку одной стороны `syncLocations` не принимает — и правильно:
    // по ней пришлось бы снять весь каталог этого CPO.
    const result = await syncLocations(
      { hubId: input.hubId, party: group.party, locations: group.locations },
      env,
    );
    parties.push({ party: group.party, result });
  }

  return { parties, skipped: catalogue.skipped, unknownPlugs: catalogue.unknownPlugs };
}

export type StatusSyncResult = {
  applied: number;
  /** Статус точки, которой нет в каталоге: push обогнал выгрузку. */
  unknownEvses: string[];
  /** Состояния, которые хаб назвал словом, нам неизвестным. */
  notes: { evseId: string; note: string }[];
};

export async function pullStatuses(
  input: { hubId: string; retries?: number },
  env: Env = process.env,
  deps: ClientDeps = {},
): Promise<StatusSyncResult> {
  assertHubRoamingOpen(env);

  const response = await postToHub(
    {
      hubId: input.hubId,
      module: "Locations",
      action: "pullEvseStatus",
      endpoint: "pullEvseStatus",
      body: { ProviderID: providerIdOf(env) },
      retries: input.retries ?? 2,
    },
    env,
    deps,
  );

  const at = new Date();
  const out: StatusSyncResult = { applied: 0, unknownEvses: [], notes: [] };

  for (const record of evseStatusRecordsOf(response.body)) {
    let update;
    try {
      update = statusOf(record);
    } catch {
      continue;
    }
    if (update.note) out.notes.push({ evseId: update.evseId, note: update.note });

    try {
      await applyEvseStatus(
        { hubId: input.hubId, evseId: update.evseId, status: update.status, at },
        env,
      );
      out.applied += 1;
    } catch (error) {
      // Статус приходит push-сообщением и может обогнать выгрузку станций.
      // Заводить точку по нему нельзя: у неё не будет ни адреса, ни разъёмов.
      if (error instanceof UnknownEvseError) {
        out.unknownEvses.push(update.evseId);
        continue;
      }
      throw error;
    }
  }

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
