// Сквозной путь «оплата PLWT → зарядка → чек» на тестовой базе и тестовой
// станции — задание канала 20261217T0523Z-a91e98, ответ владельца 17.12
// «Да, на тестовой базе».
//
// Сайт в сеть Trientes не ходит (`hold-service.ts`): о сети он знает только
// со слов оракула. Поэтому оракула здесь играет сам тест — через внутренние
// маршруты `/api/internal/plwt/sessions/*`, со своим токеном и без
// X-Forwarded-For, как настоящий оракул через ssh-туннель. Станция — пункт
// из фикстуры, названный в `PLWT_SIM_POINT_ID` только в окружении этого
// прогона. Сессию открывает не сервис, а серверное действие страницы пункта в
// кабинете оператора — то, что нажимает персонал.
//
// Ни одного вызова наружу: шина realtime подменена, сторож test-setup
// отказывает `fetch` целиком. Ничего не подписывается.
//
// Единицы PLWT — `bigint` везде. В тело запроса они уходят числом JSON (так
// их ждёт оракул), но в тесте ни разу не становятся `number`: см. `json()`.
//
// Ходит в репетиционную базу (CLAUDE.md, «Known gotchas»). Только в неё:
// сторож src/test-setup.ts подменяет клиент на любой другой базе, а здесь —
// второй слой, свой отказ до первого запроса, как в access-audit.test.ts.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { blake2b } from "@noble/hashes/blake2.js";
import { bytesToHex } from "@noble/hashes/utils.js";
import { NextRequest } from "next/server";
import { renderToStaticMarkup } from "react-dom/server";
import { prisma } from "@/lib/prisma";
import { REFUSED_DATABASE_URL, testDatabaseVerdict } from "@/lib/testing/test-env-guard";
import {
  SESSION_TTL_MINUTES,
  expireUnpaidSessions,
  plwtMinKwh,
  readSession,
  readSessionByCode,
  stallPlwtSessions,
  type PlwtSessionView,
} from "./hold-service";
import { buildPlwtReceipt, shortAddress } from "./receipt";
import { UNITS_PER_KWH, sessionRef } from "./session-ref";
import { seedPlwtPoint, wipePlwtPoint, type PlwtPointFixture } from "./__fixtures__/plwt-point";

// Второй слой: адрес из окружения — только репетиционная база. Мёртвый адрес
// сторожа test-setup тоже отказ, но со своей строкой.
const verdict = testDatabaseVerdict(process.env.DATABASE_URL);
if (!verdict.ok || process.env.DATABASE_URL === REFUSED_DATABASE_URL) {
  throw new Error(
    `e2e-flow.test.ts: только на poolwatt_test — ${verdict.ok ? "сторож test-setup уже отказал" : verdict.reason}`,
  );
}

// Сеанс оператора — подменой auth(), как в plwt-actions.test.ts. Маршруты
// оракула сеанса не спрашивают, но общая обвязка тянет тот же модуль.
const authSession = vi.fn();
vi.mock("@/lib/auth", () => ({ auth: () => authSession() }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

// Терминалу события уходят через Redis; в этом прогоне шины нет и не надо.
const published = vi.fn();
vi.mock("@/lib/exchange/realtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/exchange/realtime")>()),
  publish: async (...args: unknown[]) => {
    published(...args);
  },
}));

// Страница чека — серверный компонент next-intl. Переводы — настоящие, из
// messages/ru.json, чтобы проверить подписи, которые видит водитель.
vi.mock("next-intl/server", async () => {
  const { readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const messages = JSON.parse(readFileSync(join(process.cwd(), "messages/ru.json"), "utf8"));
  return {
    setRequestLocale: () => undefined,
    getTranslations: async (namespace: string) => {
      const table = namespace
        .split(".")
        .reduce((node: Record<string, unknown>, part) => node[part] as Record<string, unknown>, messages);
      return (key: string) => String(table[key]);
    },
  };
});
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

const PREFIX = "test_plwte2e_";
const TOKEN = "e2e-oracle-token-of-at-least-32-random-bytes";
const STATION = "tr5StationAddressForE2E";
const PAYER = "tr5PayerAddressOfTheDriverForE2E";
const UNITS = BigInt(UNITS_PER_KWH);

let fx: PlwtPointFixture;
let actions: typeof import("@/app/[locale]/me/charger-operator/[id]/points/[pointId]/plwt-actions");
let sessions: typeof import("@/app/api/internal/plwt/sessions/route");
let hold: typeof import("@/app/api/internal/plwt/sessions/[id]/hold/route");
let captured: typeof import("@/app/api/internal/plwt/sessions/[id]/captured/route");
let stop: typeof import("@/app/api/internal/plwt/sessions/[id]/stop/route");
let settled: typeof import("@/app/api/internal/plwt/sessions/[id]/settled/route");
let simMeter: typeof import("@/app/api/internal/plwt/sessions/[id]/sim-meter/route");
let receiptPage: typeof import("@/app/[locale]/plwt/[code]/page");

// ── окружение: только этого прогона, в .env* ничего не пишется ──────────────

const saved: Record<string, string | undefined> = {};

function setEnv(values: Record<string, string | undefined>) {
  for (const [key, value] of Object.entries(values)) {
    if (!(key in saved)) saved[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

// ── запросы оракула ─────────────────────────────────────────────────────────

/**
 * JSON, в котором `bigint` уходит числом, а не строкой и не через `Number()`:
 * значение сначала метится строкой, потом с него снимаются кавычки.
 */
function json(value: unknown): string {
  return JSON.stringify(value, (_key, v) => (typeof v === "bigint" ? `__bigint__${v}` : v)).replace(
    /"__bigint__(-?\d+)"/g,
    "$1",
  );
}

interface OracleCall {
  path?: string;
  method?: "GET" | "POST";
  /** `null` — без заголовка Authorization вовсе. */
  token?: string | null;
  /** Запрос пришёл через nginx из интернета. */
  proxied?: boolean;
  body?: unknown;
  idemKey?: string;
}

let keyCounter = 0;
/** Ключи идемпотентности с префиксом файла: уборка снимает только свои. */
const freshKey = () => `${PREFIX}${(keyCounter += 1)}`;

function oracle(call: OracleCall): NextRequest {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (call.token !== null) headers.authorization = `Bearer ${call.token ?? TOKEN}`;
  if (call.proxied) headers["x-forwarded-for"] = "203.0.113.9";
  const method = call.method ?? "POST";
  if (method === "POST") headers["idempotency-key"] = call.idemKey ?? freshKey();
  return new NextRequest(`http://127.0.0.1:3000${call.path ?? "/api/internal/plwt/sessions/x"}`, {
    method,
    headers,
    ...(method === "GET" ? {} : { body: json(call.body ?? {}) }),
  });
}

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

async function read(response: Response) {
  return (await response.json()) as Record<string, unknown>;
}

interface HoldBody {
  holdId: string;
  payer: string;
  amountUnits: bigint;
  expiresAt: number;
  block: bigint;
  txIndex: number;
  eventIndex: number;
}

const holdBody = (amountUnits: bigint, holdId = "hold-e2e"): HoldBody => ({
  holdId,
  payer: PAYER,
  amountUnits,
  expiresAt: Date.now() + 3_600_000,
  block: BigInt(7_200_001),
  txIndex: 2,
  eventIndex: 0,
});

// ── единицы ─────────────────────────────────────────────────────────────────

/** «4.750» → 4750n. Три знака — ровно единицы сети. */
function kwhToUnits(kwh: string): bigint {
  const match = /^(\d+)\.(\d{3})$/.exec(kwh);
  if (!match) throw new Error(`не кВт·ч с тремя знаками: ${kwh}`);
  return BigInt(match[1]) * UNITS + BigInt(match[2]);
}

/** 4750n → 4.75 — кВт·ч для тела sim-meter; это кВт·ч, а не единицы PLWT. */
const unitsToKwhNumber = (units: bigint) => Number(`${units / UNITS}.${(units % UNITS).toString().padStart(3, "0")}`);

/** Ровно то, что считает кошелёк: blake2b-256 от ASCII `plwt:1:<код>`. */
function independentSessionRef(code: string): string {
  return `0x${bytesToHex(blake2b(new TextEncoder().encode(`plwt:1:${code}`), { dkLen: 32 }))}`;
}

// ── журнал ──────────────────────────────────────────────────────────────────

async function journal(sessionId: string, action: string) {
  return prisma.auditLog.findMany({
    where: { entity: "PlwtChargeSession", entityId: sessionId, action },
  });
}

const journalCount = (sessionId: string) =>
  prisma.auditLog.count({ where: { entity: "PlwtChargeSession", entityId: sessionId } });

async function current(id: string): Promise<PlwtSessionView> {
  const session = await readSession(id);
  if (!session) throw new Error(`сессии ${id} нет`);
  return session;
}

// ── сессия от персонала пункта ──────────────────────────────────────────────

const asOwner = () =>
  authSession.mockResolvedValue({ user: { id: fx.ownerUserId, username: "owner", role: "USER" } });

async function openByStaff(requestedKwh = 10): Promise<PlwtSessionView> {
  asOwner();
  const result = await actions.createPlwtSessionAction({
    pointId: fx.pointId,
    connectorId: fx.connectorId,
    requestedKwh,
  });
  expect(result).toMatchObject({ ok: true });
  return result.session as unknown as PlwtSessionView;
}

async function openAndHold(heldUnits: bigint): Promise<PlwtSessionView> {
  const session = await openByStaff();
  const response = await hold.POST(oracle({ body: holdBody(heldUnits) }), ctx(session.id));
  expect(response.status).toBe(200);
  return current(session.id);
}

// ── подготовка ──────────────────────────────────────────────────────────────

async function cleanup() {
  await prisma.idempotencyRecord.deleteMany({
    where: { userKey: "plwt-oracle", key: { startsWith: PREFIX } },
  });
  await wipePlwtPoint(PREFIX);
}

beforeAll(async () => {
  await cleanup();
  fx = await seedPlwtPoint(PREFIX);
  setEnv({
    PLWT_HOLDS: "open",
    PLWT_STATION_ADDRESS: STATION,
    PLWT_ORACLE_TOKEN_SHA256: createHash("sha256").update(TOKEN).digest("hex"),
    PLWT_MIN_KWH: "2",
    PLWT_SIM_POINT_ID: fx.pointId,
  });
  actions = await import("@/app/[locale]/me/charger-operator/[id]/points/[pointId]/plwt-actions");
  sessions = await import("@/app/api/internal/plwt/sessions/route");
  hold = await import("@/app/api/internal/plwt/sessions/[id]/hold/route");
  captured = await import("@/app/api/internal/plwt/sessions/[id]/captured/route");
  stop = await import("@/app/api/internal/plwt/sessions/[id]/stop/route");
  settled = await import("@/app/api/internal/plwt/sessions/[id]/settled/route");
  simMeter = await import("@/app/api/internal/plwt/sessions/[id]/sim-meter/route");
  receiptPage = await import("@/app/[locale]/plwt/[code]/page");
});

afterAll(async () => {
  await cleanup();
  setEnv(saved);
});

// ── счастливый путь ─────────────────────────────────────────────────────────

describe("счастливый путь: пункт → удержание → кВт·ч → списания → закрытие → чек", () => {
  // Шаги идут по порядку и делят одну сессию, как её делят персонал и оракул.
  const REQUESTED_KWH = 10;
  const HELD = BigInt(REQUESTED_KWH) * UNITS;
  // Показания имитатора в единицах: 1.5, 3.25, 4.75 кВт·ч.
  const METER_STEPS = [BigInt(1_500), BigInt(3_250), BigInt(4_750)];
  const DELIVERED = METER_STEPS[METER_STEPS.length - 1];

  let session: PlwtSessionView;
  let qr: string;

  it("а) персонал пункта открывает сессию: «ждёт оплаты», код и session_ref", async () => {
    asOwner();
    const result = await actions.createPlwtSessionAction({
      pointId: fx.pointId,
      connectorId: fx.connectorId,
      requestedKwh: REQUESTED_KWH,
    });
    expect(result.ok).toBe(true);
    session = result.session as unknown as PlwtSessionView;
    qr = result.qr ?? "";

    expect(session.status).toBe("AWAITING_HOLD");
    expect(session.simulated).toBe(true);
    expect(session.pointId).toBe(fx.pointId);
    expect(session.code).toMatch(/^[A-Za-z0-9]{16}$/);
    expect(session.sessionRef).toBe(independentSessionRef(session.code));
    expect(session.sessionRef).toBe(sessionRef(session.code));
    expect(qr).toBe(
      `trientes:plwt?instance=1&station=${STATION}&session=${session.code}&kwh=${REQUESTED_KWH}`,
    );

    const [created] = await journal(session.id, "plwt.session.created");
    expect(created).toMatchObject({ actor: fx.ownerUserId });
    expect(created.after).toMatchObject({
      sessionRef: session.sessionRef,
      requestedKwh: REQUESTED_KWH,
      pointId: fx.pointId,
      simulated: true,
    });
    expect(await journalCount(session.id)).toBe(1);
  });

  it("а2) оракул видит её в списке ожидающих вместе с session_ref — без кода", async () => {
    const response = await sessions.GET(
      oracle({ path: "/api/internal/plwt/sessions?status=awaiting", method: "GET" }),
    );
    expect(response.status).toBe(200);
    const payload = await read(response);
    const listed = (payload.sessions as { id: string; sessionRef: string; status: string }[]).find(
      (s) => s.id === session.id,
    );
    expect(listed).toMatchObject({ sessionRef: session.sessionRef, status: "AWAITING_HOLD" });
    expect(JSON.stringify(payload)).not.toContain(session.code);
  });

  it("б) оракул сообщает удержание под 10 кВт·ч — сессия принята и идёт", async () => {
    const response = await hold.POST(oracle({ body: holdBody(HELD) }), ctx(session.id));
    expect(response.status).toBe(200);
    expect(await read(response)).toMatchObject({ accepted: true, plannedKwh: "10.000" });

    session = await current(session.id);
    expect(session.status).toBe("ACTIVE");
    expect(BigInt(session.heldUnits)).toBe(HELD);
    expect(session.holdId).toBe("hold-e2e");
    expect(session.payer).toBe(PAYER);

    const [accepted] = await journal(session.id, "plwt.hold.accepted");
    expect(accepted).toMatchObject({ actor: "plwt-oracle" });
    expect(accepted.after).toMatchObject({ heldUnits: HELD.toString(), plannedKwh: "10.000" });

    const live = await read(
      await sessions.GET(oracle({ path: "/api/internal/plwt/sessions?status=live", method: "GET" })),
    );
    expect((live.sessions as { id: string }[]).map((s) => s.id)).toContain(session.id);
  });

  it("в, г) показания имитатора шагами, и после каждого — списание нарастающим итогом", async () => {
    let block = BigInt(7_200_010);
    for (const [index, units] of METER_STEPS.entries()) {
      const meter = await simMeter.POST(
        oracle({ body: { kwhTotal: unitsToKwhNumber(units), powerKw: 22 } }),
        ctx(session.id),
      );
      expect(meter.status).toBe(200);
      session = await current(session.id);
      expect(session.status).toBe("ACTIVE");
      expect(kwhToUnits(session.deliveredKwh)).toBe(units);
      // Журнал — строка на каждый целый кВт·ч (решение владельца 17.12), не на показание.
      void index;
      expect(await journal(session.id, "plwt.sim.kwh")).toHaveLength(Number(units / UNITS));

      // Списано = кВт·ч × UNITS_PER_KWH, и не дельтой, а итогом.
      const capture = kwhToUnits(session.deliveredKwh);
      block += BigInt(1);
      const response = await captured.POST(
        oracle({ body: { capturedUnits: capture, block, tx: `${block}-0` } }),
        ctx(session.id),
      );
      expect(response.status).toBe(200);
      session = await current(session.id);
      expect(session.status).toBe("ACTIVE");
      expect(BigInt(session.capturedUnits)).toBe(units);

      const rows = await journal(session.id, "plwt.captured");
      expect(rows).toHaveLength(index + 1);
      expect(rows.map((row) => (row.after as { capturedUnits: string }).capturedUnits)).toContain(
        units.toString(),
      );
    }

    const ticks = await prisma.plwtSessionTick.count({ where: { sessionId: session.id } });
    expect(ticks).toBe(METER_STEPS.length);
  });

  it("д) остановка, затем закрытие: возврат = удержание − списано", async () => {
    const stopped = await stop.POST(
      oracle({ body: { reason: "oracle:e2e-stop" } }),
      ctx(session.id),
    );
    expect(stopped.status).toBe(200);
    session = await current(session.id);
    expect(session.status).toBe("FINISHING");
    expect(session.closeReason).toBe("oracle:e2e-stop");
    const [stopping] = await journal(session.id, "plwt.session.stopping");
    expect(stopping.after).toMatchObject({ reason: "oracle:e2e-stop", deliveredKwh: "4.750" });

    const capturedTotal = BigInt(session.capturedUnits);
    const refund = BigInt(session.heldUnits) - capturedTotal;
    expect(refund).toBe(HELD - DELIVERED);

    const response = await settled.POST(
      oracle({
        body: {
          capturedUnits: capturedTotal,
          refundedUnits: refund,
          closeBlock: BigInt(7_200_099),
          closeTx: "7200099-1",
          closeReason: "Closed",
        },
      }),
      ctx(session.id),
    );
    expect(response.status).toBe(200);
    const payload = await read(response);
    expect(payload.receipt).toMatchObject({
      capturedPlwt: "4.750",
      refundedPlwt: "5.250",
      deliveredKwh: "4.750",
    });

    session = await current(session.id);
    expect(session.status).toBe("SETTLED");
    expect(BigInt(session.capturedUnits)).toBe(DELIVERED);
    expect(BigInt(session.refundedUnits)).toBe(HELD - DELIVERED);
    expect(BigInt(session.capturedUnits) + BigInt(session.refundedUnits)).toBe(BigInt(session.heldUnits));

    const [settledRow] = await journal(session.id, "plwt.session.settled");
    expect(settledRow).toMatchObject({ actor: "plwt-oracle" });
    expect(settledRow.after).toMatchObject({
      capturedUnits: DELIVERED.toString(),
      refundedUnits: (HELD - DELIVERED).toString(),
      closeTx: "7200099-1",
      closeReason: "Closed",
      // Итог показаний — в строке закрытия: строки по кВт·ч их не перечисляют.
      readings: METER_STEPS.length,
    });
  });

  it("е) чек по коду: списано, возвращено, кВт·ч; адрес водителя — только укороченный", async () => {
    const byCode = await readSessionByCode(session.code);
    expect(byCode?.id).toBe(session.id);
    const receipt = buildPlwtReceipt(byCode as PlwtSessionView);
    expect(receipt).toMatchObject({
      code: session.code,
      sessionRef: session.sessionRef,
      deliveredKwh: "4.750",
      capturedPlwt: "4.750",
      refundedPlwt: "5.250",
      closeTx: "7200099-1",
      closeReason: "Closed",
      simulated: true,
    });
    expect(receipt?.payerShort).toBe(shortAddress(PAYER));
    expect(receipt?.payerShort).not.toBe(PAYER);
    expect(JSON.stringify(receipt)).not.toContain(PAYER);

    // То же глазами водителя — страница чека.
    const html = renderToStaticMarkup(
      await receiptPage.default({ params: Promise.resolve({ locale: "ru", code: session.code }) }),
    );
    expect(html).toContain("Чек за зарядку");
    expect(html).toContain("Имитация зарядки");
    expect(html).toContain("4.750 kWh");
    expect(html).toContain("Списано");
    expect(html).toContain("4.750 PLWT");
    expect(html).toContain("Возвращено");
    expect(html).toContain("5.250 PLWT");
    expect(html).toContain(shortAddress(PAYER) as string);
    expect(html).not.toContain(PAYER);
  });

  it("чека нет ни у чужого кода, ни у нерассчитанной сессии", async () => {
    await expect(
      receiptPage.default({ params: Promise.resolve({ locale: "ru", code: "NoSuchCode000000" }) }),
    ).rejects.toThrow("NEXT_NOT_FOUND");

    const waiting = await openByStaff();
    await expect(
      receiptPage.default({ params: Promise.resolve({ locale: "ru", code: waiting.code }) }),
    ).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("единицы PLWT в ответах — целые строки, а не дробные числа", () => {
    for (const units of [session.heldUnits, session.capturedUnits, session.refundedUnits]) {
      expect(units).toMatch(/^\d+$/);
      expect(typeof BigInt(units)).toBe("bigint");
    }
  });
});

// ── отказные пути ───────────────────────────────────────────────────────────

describe("отказы", () => {
  it("удержание ниже PLWT_MIN_KWH — 409 below-min, сессия ждёт дальше", async () => {
    const session = await openByStaff();
    const minUnits = BigInt(Math.round(plwtMinKwh() * UNITS_PER_KWH));
    const response = await hold.POST(
      oracle({ body: holdBody(minUnits - BigInt(1)) }),
      ctx(session.id),
    );
    expect(response.status).toBe(409);
    expect(await read(response)).toMatchObject({ accepted: false, reason: "below-min" });

    const after = await current(session.id);
    expect(after.status).toBe("AWAITING_HOLD");
    expect(BigInt(after.heldUnits)).toBe(BigInt(0));
    expect(await journal(session.id, "plwt.hold.accepted")).toHaveLength(0);
  });

  it("повтор того же удержания — без второго приёма", async () => {
    const session = await openByStaff();
    const body = holdBody(BigInt(10) * UNITS);
    const key = freshKey();
    const first = await hold.POST(oracle({ body, idemKey: key }), ctx(session.id));
    const again = await hold.POST(oracle({ body, idemKey: key }), ctx(session.id));
    expect(first.status).toBe(200);
    expect(again.status).toBe(200);
    expect(again.headers.get("Idempotency-Replayed")).toBe("true");

    // Тот же holdId под новым ключом — уже решённое: принято одно.
    const late = await hold.POST(oracle({ body }), ctx(session.id));
    expect(late.status).toBe(409);
    expect(await read(late)).toMatchObject({ reason: "not-awaiting" });

    expect(BigInt((await current(session.id)).heldUnits)).toBe(BigInt(10) * UNITS);
    expect(await journal(session.id, "plwt.hold.accepted")).toHaveLength(1);
  });

  it("повтор того же списания — без двойного счёта", async () => {
    const session = await openAndHold(BigInt(10) * UNITS);
    const body = { capturedUnits: BigInt(2_000), block: BigInt(7_200_300), tx: "7200300-0" };
    const key = freshKey();
    const first = await captured.POST(oracle({ body, idemKey: key }), ctx(session.id));
    const again = await captured.POST(oracle({ body, idemKey: key }), ctx(session.id));
    expect(first.status).toBe(200);
    expect(again.status).toBe(200);
    expect(again.headers.get("Idempotency-Replayed")).toBe("true");

    // То же число под новым ключом: итог не растёт — отказ, а не «ещё 2 PLWT».
    const repeated = await captured.POST(oracle({ body }), ctx(session.id));
    expect(repeated.status).toBe(409);
    expect(await read(repeated)).toMatchObject({ reason: "captured-not-growing" });

    expect(BigInt((await current(session.id)).capturedUnits)).toBe(BigInt(2_000));
    expect(await journal(session.id, "plwt.captured")).toHaveLength(1);
  });

  it("списание больше удержания — 409, ничего не записано", async () => {
    const held = BigInt(5) * UNITS;
    const session = await openAndHold(held);
    const before = await journalCount(session.id);
    const response = await captured.POST(
      oracle({ body: { capturedUnits: held + BigInt(1), block: BigInt(7_200_400), tx: "7200400-0" } }),
      ctx(session.id),
    );
    expect(response.status).toBe(409);
    expect(await read(response)).toMatchObject({ reason: "captured-above-hold" });
    expect(BigInt((await current(session.id)).capturedUnits)).toBe(BigInt(0));
    expect(await journalCount(session.id)).toBe(before);
  });

  it("оракул через nginx (X-Forwarded-For) — 403 даже с верным токеном", async () => {
    const session = await openByStaff();
    const list = await sessions.GET(
      oracle({ path: "/api/internal/plwt/sessions", method: "GET", proxied: true }),
    );
    expect(list.status).toBe(403);
    const posted = await hold.POST(
      oracle({ body: holdBody(BigInt(10) * UNITS), proxied: true }),
      ctx(session.id),
    );
    expect(posted.status).toBe(403);
    expect((await current(session.id)).status).toBe("AWAITING_HOLD");
    expect(await journal(session.id, "plwt.hold.accepted")).toHaveLength(0);
  });

  it("оракул без токена — отказ (401 по разделу 5.0), и снаружи без токена — 403", async () => {
    const session = await openByStaff();
    const bare = await hold.POST(
      oracle({ body: holdBody(BigInt(10) * UNITS), token: null }),
      ctx(session.id),
    );
    // Локально без токена сторож отвечает 401: «кто ты» раньше не спрошен.
    expect(bare.status).toBe(401);
    const outside = await hold.POST(
      oracle({ body: holdBody(BigInt(10) * UNITS), token: null, proxied: true }),
      ctx(session.id),
    );
    expect(outside.status).toBe(403);
    expect((await current(session.id)).status).toBe("AWAITING_HOLD");
    expect(await journal(session.id, "plwt.hold.accepted")).toHaveLength(0);
  });

  it("без удержания дольше окна оплаты — expireUnpaidSessions закрывает, позднее удержание — отказ", async () => {
    const session = await openByStaff();
    // Окно оплаты истекло: двигаем срок этой сессии, а не часы всего прогона —
    // иначе воркер закрыл бы и чужие сессии соседних файлов.
    await prisma.plwtChargeSession.update({
      where: { id: session.id },
      data: { payExpiresAt: new Date(Date.now() - 1_000) },
    });
    expect(await expireUnpaidSessions()).toBeGreaterThanOrEqual(1);

    const after = await current(session.id);
    expect(after.status).toBe("EXPIRED_UNPAID");
    expect(after.closeReason).toBe("pay-expired");
    const [expired] = await journal(session.id, "plwt.session.expired");
    expect(expired).toMatchObject({ actor: "worker" });

    const late = await hold.POST(oracle({ body: holdBody(BigInt(10) * UNITS) }), ctx(session.id));
    expect(late.status).toBe(409);
    expect(await read(late)).toMatchObject({ reason: "not-awaiting" });
  });

  it(`без показаний дольше ${SESSION_TTL_MINUTES} минут — stallPlwtSessions останавливает`, async () => {
    const session = await openAndHold(BigInt(10) * UNITS);
    expect(
      (await simMeter.POST(oracle({ body: { kwhTotal: 1, powerKw: 11 } }), ctx(session.id))).status,
    ).toBe(200);
    await prisma.plwtChargeSession.update({
      where: { id: session.id },
      data: { lastMeterAt: new Date(Date.now() - (SESSION_TTL_MINUTES + 1) * 60_000) },
    });
    // Свою сессию проверяем по её статусу, а не по числу: соседние файлы
    // гоняют того же воркера в ту же базу.
    await stallPlwtSessions();

    const after = await current(session.id);
    expect(after.status).toBe("FINISHING");
    expect(after.closeReason).toBe("stalled");
    const [stopping] = await journal(session.id, "plwt.session.stopping");
    expect(stopping).toMatchObject({ actor: "worker" });

    // Остановленный сеанс показаний больше не берёт.
    const meter = await simMeter.POST(oracle({ body: { kwhTotal: 2, powerKw: 11 } }), ctx(session.id));
    expect(meter.status).toBe(409);
  });

  it("остановка до первого кВт·ч — возвращается всё удержание", async () => {
    const held = BigInt(8) * UNITS;
    const session = await openAndHold(held);
    expect(
      (await stop.POST(oracle({ body: { reason: "button" } }), ctx(session.id))).status,
    ).toBe(200);
    const stopped = await current(session.id);
    expect(stopped.status).toBe("FINISHING");
    expect(kwhToUnits(stopped.deliveredKwh)).toBe(BigInt(0));

    const refund = BigInt(stopped.heldUnits) - BigInt(stopped.capturedUnits);
    expect(refund).toBe(held);
    const response = await settled.POST(
      oracle({
        body: {
          capturedUnits: BigInt(0),
          refundedUnits: refund,
          closeBlock: BigInt(7_200_500),
          closeTx: "7200500-0",
          closeReason: "Closed",
        },
      }),
      ctx(session.id),
    );
    expect(response.status).toBe(200);
    expect((await read(response)).receipt).toMatchObject({
      deliveredKwh: "0.000",
      capturedPlwt: "0.000",
      refundedPlwt: "8.000",
    });
    const after = await current(session.id);
    expect(after.status).toBe("SETTLED");
    expect(BigInt(after.refundedUnits)).toBe(held);
    expect(await journal(session.id, "plwt.session.settled")).toHaveLength(1);
  });
});
