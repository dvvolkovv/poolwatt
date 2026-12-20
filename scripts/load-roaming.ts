#!/usr/bin/env tsx
import "./load-env";

// Шесть нагрузочных проб шлюза eMSP — задача 1.2.4 этапа 1 единого ТЗ.
//
// Пороги взяты из нефункциональных требований ТЗ и перечислены в
// `docs/integration/roaming-test-plan.md`, раздел «Нагрузочные тесты»: каталог
// до 1 млн точек, до 100 обновлений статуса в секунду, авторизация токена до
// 1 с, доступность 99,9 % в месяц.
//
// Как у пробы матчинга (`scripts/load-matching.ts`): дело пробы — померить и
// напечатать, а выход с кодом 1 при превышении порога нужен, чтобы пробой
// можно было закрыть выкладку. Проба, всегда зелёная, ничего не сторожит.
//
// **Чего эти пробы не доказывают.** Ни одна не говорит с настоящим хабом и не
// трогает настоящих денег: через подставной узел не проверяются TLS,
// клиентский сертификат mTLS, разрешение имён, задержка сети и ограничитель
// скорости Hubject. Пробы отвечают на вопрос «выдержит ли наша сторона».
//
// Прогон (см. CLAUDE.md про репетиционную базу — **не на боевом сервере**):
//   POOLWATT_TESTS_NETWORK=1 NODE_ENV=test DATABASE_URL=…/poolwatt_test \
//     npx tsx scripts/load-roaming.ts --probe=catalogue --stage=parse
//
// Пробы по стадиям: `parse` — только разбор и перевод, без единого обращения к
// базе; `apply` — приём в базу. Деление не ради удобства: прогон с базой
// возможен только на отдельной машине, а стадия разбора даёт настоящие числа и
// без неё — и именно в ней лежит гигабайт JSON.

import { randomUUID } from "node:crypto";

import { prisma } from "@/lib/prisma";
import {
  applyEvseStatus,
  syncLocations,
  type CatalogueLocation,
  type CatalogueParty,
} from "@/lib/emsp/catalogue";
import { toMeasuredCdr } from "@/lib/emsp/oicp/cdr";
import { statusOf, toCatalogue } from "@/lib/emsp/oicp/evse-data";
import {
  evseDataRecordsOf,
  evseStatusRecordsOf,
} from "@/lib/emsp/oicp/envelope";
import { openHold } from "@/lib/emsp/hold-store";
import { ingestCdr, openSession } from "@/lib/emsp/session-store";
import {
  cdrBatches,
  evseDataBatches,
  evseStatusBatches,
  evseIdAt,
} from "@/lib/emsp/testing/hub-bodies";

/* ───────────────────────── пороги ───────────────────────── */

/**
 * Окно суточной выгрузки каталога. **Это наше число, а не число ТЗ:** ТЗ
 * говорит «укладывается в окно суточной выгрузки», а самого окна не называет.
 * Час выбран по расписанию воркера: полная выгрузка станций стоит в 03:50, и
 * закончиться она обязана до утреннего часа пик, а не «до завтра» — пока она
 * идёт, состояния точек ходят каждые пять минут и ложатся в `unknownEvses`.
 */
const CATALOGUE_WINDOW_MS = 60 * 60 * 1000;

/** Порог ТЗ: до 100 обновлений состояния в секунду. */
const STATUS_RATE = 100;

/** Порог ТЗ: пин на карте не старше 60 секунд. */
const PIN_AGE_BUDGET_MS = 60_000;

/** Порог ТЗ: авторизация токена до 1 секунды (95-й процентиль). */
const AUTHORIZE_P95_BUDGET_MS = 1_000;

/** Порог ТЗ: доступность 99,9 % в месяц. */
const AVAILABILITY_FLOOR = 0.999;

/* ───────────────────────── ключи ───────────────────────── */

type Options = {
  probe: string;
  stage: "parse" | "apply";
  evses: number;
  operators: number;
  cdrs: number;
  duplicateRate: number;
  spoilRate: number;
  starts: number;
  concurrency: number;
  seed: number;
  days: number;
  baseUrl: string;
  inboundKey: string;
  batchSize: number;
  /** Мерить так, как приходит ответ хаба: строкой JSON, которую ещё надо разобрать. */
  wire: boolean;
  keep: boolean;
};

function flag(name: string, fallback: number): number {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? Number(hit.split("=")[1]) : fallback;
}

function word(name: string, fallback: string): string {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? hit.split("=").slice(1).join("=") : fallback;
}

function options(): Options {
  const stage = word("stage", "parse");
  return {
    probe: word("probe", ""),
    stage: stage === "apply" ? "apply" : "parse",
    evses: flag("evses", 1_000_000),
    operators: flag("operators", 20),
    cdrs: flag("cdrs", 10_000),
    duplicateRate: flag("duplicates", 0.05),
    spoilRate: flag("spoil", 0.01),
    starts: flag("starts", 200),
    concurrency: flag("concurrency", 50),
    seed: flag("seed", 1),
    days: flag("days", 30),
    baseUrl: word("base-url", "http://127.0.0.1:3000"),
    inboundKey: word("inbound-key", process.env.HUB_INBOUND_KEY ?? ""),
    batchSize: flag("batch", 1_000),
    wire: process.argv.includes("--wire"),
    keep: process.argv.includes("--keep"),
  };
}

/* ─────────────────────── сторожа прогона ─────────────────────── */

function databaseName(): string {
  const url = process.env.DATABASE_URL ?? "";
  return url.split("/").pop()?.split("?")[0] ?? "";
}

/**
 * Пробы с записью работают только по репетиционной базе, и ключа «всё равно
 * делай» у них нет — в отличие от пробы матчинга, чьи строки помечены
 * префиксом и убираются. Миллион станций в боевом каталоге надёжно не убрать, а
 * нагрузка на кластер, где живёт боевая база, бьёт по сайту, а не по пробе.
 */
function assertThrowawayDatabase(): void {
  const database = databaseName();
  if (/test/i.test(database)) return;
  console.error(
    `Отказ: база «${database}» не репетиционная. Проба пишет сотни тысяч строк — ` +
      `укажите DATABASE_URL на poolwatt_test. Обхода у этого отказа нет.`,
  );
  process.exit(2);
}

/** HTTP-пробы бьют только по петле: декабрьский прогон по боевому адресу завёл в боевой базе живые фикстуры. */
function assertLoopback(baseUrl: string): void {
  let host = "";
  try {
    host = new URL(baseUrl).hostname;
  } catch {
    host = "";
  }
  if (host === "127.0.0.1" || host === "localhost" || host === "::1") return;
  console.error(
    `Отказ: ${baseUrl} — не петля. Нагрузочная проба по чужому адресу не идёт.`,
  );
  process.exit(2);
}

/**
 * Гейт роуминга в окружении пробы. Адрес — настоящий испытательный узел
 * Hubject: наружу проба не ходит, подставной узел подставляется подменой
 * `fetch`, а адресный сторож `endpoints.ts` остаётся нетронутым.
 */
function openGate(): void {
  process.env.HUB_ROAMING = "open";
  process.env.EMSP_PROVIDER_ID =
    process.env.EMSP_PROVIDER_ID?.trim() || "SK-PWT";
  process.env.HUB_OICP_URL = "https://service-qa.hubject.com";
  process.env.HUB_OICP_TOKEN =
    process.env.HUB_OICP_TOKEN?.trim() || "load-probe";
}

/** Свой хаб у каждой пробы: данные пробы и данные хаба не пересекаются ни в одной таблице. */
function hubIdOf(probe: string): string {
  return `load-probe-${probe}`;
}

/* ─────────────────────── измерения ─────────────────────── */

class Latencies {
  private readonly values: number[] = [];

  add(ms: number): void {
    this.values.push(ms);
  }

  get count(): number {
    return this.values.length;
  }

  percentile(share: number): number {
    if (this.values.length === 0) return 0;
    const sorted = [...this.values].sort((a, b) => a - b);
    const index = Math.min(
      sorted.length - 1,
      Math.floor(share * sorted.length),
    );
    return sorted[index];
  }

  line(): string {
    return (
      `p50 ${this.percentile(0.5).toFixed(1)} мс, p95 ${this.percentile(0.95).toFixed(1)} мс, ` +
      `p99 ${this.percentile(0.99).toFixed(1)} мс, макс ${this.percentile(1).toFixed(1)} мс`
    );
  }
}

type Verdict = { ok: boolean; lines: string[] };

function mib(bytes: number): string {
  return `${(bytes / 1024 / 1024).toFixed(0)} МиБ`;
}

/**
 * Тело так, как оно приходит от хаба: строкой JSON. Разбор строки — настоящий
 * шаг выгрузки, и без него проба занижает и время, и пик памяти: объекты
 * генератора попадают в разбор, минуя сериализацию.
 */
function overTheWire(
  body: unknown,
  wire: boolean,
  countBytes: (size: number) => void,
): unknown {
  if (!wire) return body;
  let text: string;
  try {
    text = JSON.stringify(body);
  } catch (error) {
    // `RangeError: Invalid string length` — это не сбой пробы, а ответ на её
    // вопрос: такой ответ хаба не становится строкой JavaScript вовсе, а
    // `postToHub` делает ровно `await response.text()`. Отличать это от
    // нехватки кучи важно: первое не лечится размером кучи.
    if (error instanceof RangeError) throw new BodyTooLargeError(error.message);
    throw error;
  }
  countBytes(Buffer.byteLength(text, "utf8"));
  return JSON.parse(text);
}

/** Ответ хаба больше, чем строка JavaScript. Кучей это не лечится. */
class BodyTooLargeError extends Error {}

/** Выполнить задачи пачками по `limit` штук одновременно. */
async function inParallel<T>(
  tasks: (() => Promise<T>)[],
  limit: number,
): Promise<T[]> {
  const out: T[] = new Array(tasks.length);
  let next = 0;
  const workers = Array.from(
    { length: Math.min(limit, tasks.length) },
    async () => {
      for (;;) {
        const index = next;
        next += 1;
        if (index >= tasks.length) return;
        out[index] = await tasks[index]();
      }
    },
  );
  await Promise.all(workers);
  return out;
}

/* ─────────────────────── проба 1: каталог ─────────────────────── */

async function probeCatalogue(o: Options): Promise<Verdict> {
  const plan = {
    seed: o.seed,
    evses: o.evses,
    operators: o.operators,
    evsesPerPool: 2,
    spoilRate: o.spoilRate,
    batchSize: o.batchSize,
  };
  const hubId = hubIdOf("catalogue");
  const lines: string[] = [];

  let records = 0;
  let evses = 0;
  let skipped = 0;
  let peakHeap = 0;
  let bytes = 0;
  const perBatch = new Latencies();
  const applyGroup = catalogueApplier(hubId);

  let tooLarge: string | null = null;
  const started = Date.now();
  try {
    for (const batch of evseDataBatches(plan)) {
      const at = Date.now();
      // `--wire` добавляет шаг, который в бою есть всегда: ответ хаба приходит
      // строкой JSON, и разбор строки стоит и времени, и памяти. Без этого шага
      // проба меряет перевод, а не выгрузку.
      const body = overTheWire(batch.body, o.wire, (size) => (bytes += size));
      const parsed = evseDataRecordsOf(body);
      const catalogue = toCatalogue(parsed, { hubId });
      records += parsed.length;
      skipped += catalogue.skipped.length;
      evses += catalogue.groups.reduce(
        (sum, group) =>
          sum + group.locations.reduce((n, l) => n + l.evses.length, 0),
        0,
      );

      if (o.stage === "apply") {
        for (const group of catalogue.groups) {
          await applyGroup(group.party, group.locations);
        }
      }

      perBatch.add(Date.now() - at);
      peakHeap = Math.max(peakHeap, process.memoryUsage().heapUsed);
    }
  } catch (error) {
    if (!(error instanceof BodyTooLargeError)) throw error;
    tooLarge = error.message;
  }
  const elapsed = Date.now() - started;

  lines.push(
    `стадия: ${o.stage === "parse" ? "разбор и перевод" : "разбор и приём в базу"}`,
  );
  lines.push(
    `записей: ${records}, точек в каталоге: ${evses}, отброшено с причиной: ${skipped}`,
  );
  lines.push(
    `время: ${(elapsed / 1000).toFixed(1)} с, ${Math.round(records / (elapsed / 1000))} записей/с`,
  );
  lines.push(`пачка по ${o.batchSize}: ${perBatch.line()}`);
  lines.push(
    o.wire
      ? `тело ответа: ${mib(bytes)} JSON (разбор строки учтён)`
      : "тело ответа: не считалось (ключ --wire добавляет разбор строки JSON)",
  );
  lines.push(`пик кучи: ${mib(peakHeap)}`);
  lines.push(
    `окно суточной выгрузки ${(CATALOGUE_WINDOW_MS / 60000).toFixed(0)} мин: ` +
      `${elapsed <= CATALOGUE_WINDOW_MS ? "уложилось" : "НЕ УЛОЖИЛОСЬ"}`,
  );
  if (tooLarge) {
    lines.push(
      `ОТВЕТ НЕ ПРИНЯТ ВОВСЕ: ${tooLarge}. Такой ответ хаба не становится строкой ` +
        `JavaScript, а транспорт читает тело через response.text()`,
    );
  }

  return {
    ok: !tooLarge && elapsed <= CATALOGUE_WINDOW_MS && records === o.evses,
    lines,
  };
}

/**
 * Приём станций стороны. `syncLocations` — полная выгрузка одной стороны, и
 * второй её вызов с другой пачкой снял бы станции первой: приём по кускам
 * обязан помнить всё, что уже принято по этой стороне. Отсюда накопитель — цена
 * честности, и в отчёте пробы она видна пиком кучи.
 */
function catalogueApplier(hubId: string) {
  const applied = new Map<string, CatalogueLocation[]>();
  return async (
    party: CatalogueParty,
    locations: readonly CatalogueLocation[],
  ) => {
    const key = `${party.countryCode}-${party.partyId}`;
    const merged = [...(applied.get(key) ?? []), ...locations];
    applied.set(key, merged);
    await syncLocations({ hubId, party, locations: merged });
  };
}

/* ─────────────────────── проба 2: поток состояний ─────────────────────── */

async function probeStatus(o: Options): Promise<Verdict> {
  const plan = {
    seed: o.seed,
    evses: o.evses,
    operators: o.operators,
    unknownStatusRate: 0.01,
    batchSize: o.batchSize,
  };
  const hubId = hubIdOf("status");
  const lines: string[] = [];

  let records = 0;
  let unknown = 0;
  let missing = 0;
  const perRecord = new Latencies();

  const started = Date.now();
  for (const batch of evseStatusBatches(plan)) {
    for (const record of evseStatusRecordsOf(batch.body)) {
      const at = Date.now();
      const update = statusOf(record);
      if (update.note) unknown += 1;
      if (o.stage === "apply") {
        try {
          await applyEvseStatus({
            hubId,
            evseId: update.evseId,
            status: update.status,
            at: new Date(),
          });
        } catch {
          // Статус точки, которой нет в каталоге, — обычное дело: статусы ходят
          // чаще станций и обгоняют их. Для пробы это не отказ, а счёт.
          missing += 1;
        }
      }
      perRecord.add(Date.now() - at);
      records += 1;
    }
  }
  const elapsed = Math.max(1, Date.now() - started);
  const rate = records / (elapsed / 1000);
  const cycleMs = (records / STATUS_RATE) * 1000;

  lines.push(
    `стадия: ${o.stage === "parse" ? "разбор" : "разбор и приём в базу"}`,
  );
  lines.push(
    `состояний: ${records}, незнакомых: ${unknown}, вне каталога: ${missing}`,
  );
  lines.push(
    `скорость: ${Math.round(rate)} состояний/с (порог ТЗ — ${STATUS_RATE}/с)`,
  );
  lines.push(`на состояние: ${perRecord.line()}`);
  lines.push(
    `возраст пина при подаче ${STATUS_RATE}/с: ${(Math.max(0, elapsed - cycleMs) / 1000).toFixed(1)} с ` +
      `отставания (порог ${PIN_AGE_BUDGET_MS / 1000} с)`,
  );

  const ok =
    rate >= STATUS_RATE && Math.max(0, elapsed - cycleMs) <= PIN_AGE_BUDGET_MS;
  return { ok, lines };
}

/* ─────────────────────── проба 3: авторизация карты ─────────────────────── */

async function probeAuthorize(o: Options): Promise<Verdict> {
  assertLoopback(o.baseUrl);
  if (!o.inboundKey) {
    console.error(
      "Отказ: нет --inbound-key (или HUB_INBOUND_KEY). Без ключа адрес отвечает 404 — и это правильно.",
    );
    process.exit(2);
  }

  const url = `${o.baseUrl.replace(/\/$/, "")}/api/roaming/oicp/${o.inboundKey}/authorize-start`;
  const latencies = new Latencies();
  let answered = 0;
  let refused = 0;

  const tasks = Array.from({ length: o.concurrency }, (_, i) => async () => {
    const at = Date.now();
    const response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        SessionID: `load-probe-auth-${i}-${randomUUID()}`,
        EvseID: evseIdAt({ evses: o.concurrency, operators: o.operators }, i),
        Identification: {
          RFIDMifareFamilyIdentification: { UID: "04A1B2C3D4E580" },
        },
      }),
    });
    latencies.add(Date.now() - at);
    if (response.status === 200) answered += 1;
    else refused += 1;
  });

  await inParallel(tasks, o.concurrency);

  const lines = [
    `одновременных запросов: ${o.concurrency}, адрес: ${url.replace(o.inboundKey, "<ключ>")}`,
    `ответов 200: ${answered}, прочих: ${refused}`,
    `задержка: ${latencies.line()}`,
    `порог 95-го процентиля — ${AUTHORIZE_P95_BUDGET_MS} мс`,
  ];
  // Ответ «не авторизован» — тоже ответ: токенов мы не выдали ни одного, и
  // проба меряет время ответа, а не согласие.
  return {
    ok: refused === 0 && latencies.percentile(0.95) <= AUTHORIZE_P95_BUDGET_MS,
    lines,
  };
}

/* ─────────────────────── проба 4: одновременные старты ─────────────────────── */

async function probeStarts(o: Options): Promise<Verdict> {
  const hubId = hubIdOf("starts");
  const userId = await probeUser();
  const lines: string[] = [];
  const latencies = new Latencies();

  // Каждый ключ подаётся дважды: одно нажатие — один сеанс и один холд, и
  // проверяется это только вторым нажатием.
  const keys = Array.from(
    { length: o.starts },
    (_, i) => `load-probe-start-${i}`,
  );
  const tasks = keys.flatMap((key, index) =>
    [0, 1].map(() => async () => {
      const at = Date.now();
      const session = await openSession({
        hubId,
        sessionId: key,
        userId,
        evseId: evseIdAt({ evses: o.starts, operators: o.operators }, index),
        holdAmount: 20,
      });
      await openHold({
        sessionRowId: session.session.id,
        userId,
        idempotencyKey: key,
        amount: 20,
      });
      latencies.add(Date.now() - at);
    }),
  );

  const started = Date.now();
  await inParallel(tasks, o.concurrency);
  const elapsed = Math.max(1, Date.now() - started);

  const sessions = await prisma.roamingSession.count({ where: { hubId } });
  const holds = await prisma.roamingHold.count({
    where: { idempotencyKey: { startsWith: "load-probe-start-" } },
  });

  lines.push(
    `ключей: ${o.starts}, нажатий: ${tasks.length}, одновременно: ${o.concurrency}`,
  );
  lines.push(
    `скорость: ${Math.round((tasks.length / elapsed) * 60_000)} нажатий в минуту`,
  );
  lines.push(`сеансов заведено: ${sessions} (должно быть ${o.starts})`);
  lines.push(`холдов заведено: ${holds} (должно быть ${o.starts})`);
  lines.push(`на нажатие: ${latencies.line()}`);

  return { ok: sessions === o.starts && holds === o.starts, lines };
}

/** Водитель пробы: строка сеанса ссылается на учётку внешним ключом. */
async function probeUser(): Promise<string> {
  const username = "load-probe-driver";
  const existing = await prisma.user.findUnique({ where: { username } });
  if (existing) return existing.id;
  const created = await prisma.user.create({
    data: { username, name: "Нагрузочная проба" },
  });
  return created.id;
}

/* ─────────────────────── проба 5: приём итоговых записей ─────────────────────── */

async function probeCdr(o: Options): Promise<Verdict> {
  const hubId = hubIdOf("cdr");
  const lines: string[] = [];
  const latencies = new Latencies();

  let parsed = 0;
  let duplicates = 0;
  let captures = 0;
  let repeatedCaptures = 0;
  const seenCapture = new Set<string>();

  const userId = o.stage === "apply" ? await probeUser() : "";
  const sessions = new Set<string>();

  const started = Date.now();
  for (const batch of cdrBatches({
    seed: o.seed,
    count: o.cdrs,
    duplicateRate: o.duplicateRate,
    batchSize: o.batchSize,
    operators: o.operators,
  })) {
    for (const item of batch.body) {
      const at = Date.now();
      const measured = toMeasuredCdr(item.record, { hubId });
      parsed += 1;
      if (item.duplicate) duplicates += 1;

      if (o.stage === "apply") {
        if (!sessions.has(measured.sessionId)) {
          await openSession({
            hubId,
            sessionId: measured.sessionId,
            userId,
            evseId: measured.evseId,
            holdAmount: 100,
          });
          sessions.add(measured.sessionId);
        }
        const result = await ingestCdr({
          hubId,
          cdrId: measured.cdrId,
          sessionId: measured.sessionId,
          evseId: measured.evseId,
          currency: "EUR",
          totalEnergyKwh: measured.totalEnergyKwh,
          totalTimeSec: measured.totalTimeSec,
          totalParkingSec: measured.totalParkingSec,
          // Цену движок считает по тарифу CPO; проба меряет приём, а не расчёт,
          // поэтому итог здесь задан и в порог не входит.
          cpoTotal: Math.round(measured.totalEnergyKwh * 39) / 100,
          periods: measured.periods,
          startedAt: measured.startedAt,
          endedAt: measured.endedAt,
        });
        if (result.money === "capture") {
          if (seenCapture.has(measured.cdrId)) repeatedCaptures += 1;
          else captures += 1;
          seenCapture.add(measured.cdrId);
        }
      }
      latencies.add(Date.now() - at);
    }
  }
  const elapsed = Math.max(1, Date.now() - started);

  lines.push(
    `стадия: ${o.stage === "parse" ? "разбор" : "разбор и приём в базу"}`,
  );
  lines.push(`записей: ${parsed}, из них повторов: ${duplicates}`);
  lines.push(
    `время: ${(elapsed / 1000).toFixed(1)} с, ${Math.round(parsed / (elapsed / 1000))} записей/с`,
  );
  lines.push(`на запись: ${latencies.line()}`);
  if (o.stage === "apply") {
    lines.push(
      `списаний назначено: ${captures}, повторных списаний: ${repeatedCaptures} (должно быть 0)`,
    );
  }

  return { ok: repeatedCaptures === 0, lines };
}

/* ─────────────────────── проба 6: доступность ─────────────────────── */

/**
 * Доступность нагрузкой не проверяется вовсе — она считается по журналу обмена
 * за период. Поэтому эта проба только читает: она годится и на боевой базе, и
 * отвечает «обменов не было» там, где гейт закрыт.
 */
async function probeAvailability(o: Options): Promise<Verdict> {
  const since = new Date(Date.now() - o.days * 24 * 60 * 60 * 1000);
  const rows = await prisma.hubMessage.findMany({
    where: { receivedAt: { gte: since }, direction: "IN" },
    select: { ok: true, receivedAt: true, module: true },
  });

  const lines: string[] = [
    `период: ${o.days} сут, ответов хаба в журнале: ${rows.length}`,
  ];
  if (rows.length === 0) {
    lines.push(
      "обменов не было ни одного — доступность по журналу не считается",
    );
    // Пустой журнал — не успех и не провал: мерить нечего, и притворяться,
    // что порог выдержан, нельзя.
    return { ok: false, lines };
  }

  const failures = rows.filter((row) => !row.ok).length;
  const share = (rows.length - failures) / rows.length;

  const byHour = new Map<string, { total: number; bad: number }>();
  for (const row of rows) {
    const key = row.receivedAt.toISOString().slice(0, 13);
    const cell = byHour.get(key) ?? { total: 0, bad: 0 };
    cell.total += 1;
    if (!row.ok) cell.bad += 1;
    byHour.set(key, cell);
  }
  const worst = [...byHour].sort(
    (a, b) => b[1].bad / b[1].total - a[1].bad / a[1].total,
  )[0];

  lines.push(
    `неудачных: ${failures}, доступность ${(share * 100).toFixed(3)} %`,
  );
  lines.push(
    `худший час: ${worst[0]} — ${worst[1].bad} из ${worst[1].total} ` +
      `(${((worst[1].bad / worst[1].total) * 100).toFixed(1)} % неудач)`,
  );
  lines.push(`порог ТЗ — ${(AVAILABILITY_FLOOR * 100).toFixed(1)} % в месяц`);

  return { ok: share >= AVAILABILITY_FLOOR, lines };
}

/* ─────────────────────── уборка ─────────────────────── */

async function cleanUp(probe: string): Promise<void> {
  const hubId = hubIdOf(probe);
  await prisma.roamingHold.deleteMany({
    where: { idempotencyKey: { startsWith: "load-probe-" } },
  });
  await prisma.roamingCdr.deleteMany({ where: { hubId } });
  await prisma.roamingSession.deleteMany({ where: { hubId } });
  await prisma.roamingEvse.deleteMany({ where: { hubId } });
  await prisma.roamingTariff.deleteMany({ where: { hubId } });
  await prisma.roamingLocation.deleteMany({ where: { hubId } });
  await prisma.roamingParty.deleteMany({ where: { hubId } });
  await prisma.hubMessage.deleteMany({ where: { hubId } });
  await prisma.user.deleteMany({ where: { username: "load-probe-driver" } });
}

/* ─────────────────────── разбор и запуск ─────────────────────── */

type Probe = {
  title: string;
  /** Что проба трогает в базе: ничего, читает, пишет, или ходит по HTTP. */
  needs: "none" | "read" | "write" | "http";
  /**
   * Пишет ли проба в базу при этих ключах. Спрашивается у самой пробы, а не
   * выводится из стадии: у «одновременных стартов» стадии разбора нет вовсе, и
   * правило «пишет только на `--stage=apply`» пустило бы её в боевую базу при
   * стадии по умолчанию.
   */
  writes: (o: Options) => boolean;
  run: (o: Options) => Promise<Verdict>;
};

const atApplyStage = (o: Options) => o.stage === "apply";
const always = () => true;
const never = () => false;

const PROBES: Record<string, Probe> = {
  catalogue: {
    title: "Наполнение каталога",
    needs: "write",
    writes: atApplyStage,
    run: probeCatalogue,
  },
  status: {
    title: "Поток состояний",
    needs: "write",
    writes: atApplyStage,
    run: probeStatus,
  },
  authorize: {
    title: "Авторизация карты",
    needs: "http",
    writes: always,
    run: probeAuthorize,
  },
  starts: {
    title: "Одновременные старты",
    needs: "write",
    writes: always,
    run: probeStarts,
  },
  cdr: {
    title: "Приём итоговых записей",
    needs: "write",
    writes: atApplyStage,
    run: probeCdr,
  },
  availability: {
    title: "Доступность",
    needs: "read",
    writes: never,
    run: probeAvailability,
  },
};

async function main(): Promise<void> {
  const o = options();
  const probe = PROBES[o.probe];
  if (!probe) {
    console.error(`Проба не названа. Есть: ${Object.keys(PROBES).join(", ")}`);
    process.exit(2);
  }

  // Стадия разбора базы не трогает — и сторож базы её не касается.
  const writes = probe.writes(o);
  if (writes) assertThrowawayDatabase();
  openGate();

  console.log(`\n${probe.title} (--probe=${o.probe})`);
  console.log(`база: ${databaseName() || "<не задана>"}\n`);

  const verdict = await probe.run(o);
  for (const line of verdict.lines) console.log(`  ${line}`);
  console.log(
    `\nитог: ${verdict.ok ? "порог выдержан" : "ПОРОГ НЕ ВЫДЕРЖАН"}\n`,
  );

  if (writes && !o.keep) await cleanUp(o.probe);
  await prisma.$disconnect();
  process.exit(verdict.ok ? 0 : 1);
}

void main();
