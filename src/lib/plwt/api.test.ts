// Служебный API оракула — поручение 2026-12-15, раздел 5.
//
// Шесть маршрутов, и у всех один сторож. Тесты раздела 5.0 (403 снаружи, 401
// без токена и с чужим, 200 с верным) идут здесь, потому что проверять их
// надо на настоящем маршруте: пропустить вызов сторожа в одном из шести
// файлов — ровно та ошибка, которую хочется поймать.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { acceptHold, createSession, readSession } from "./hold-service";
import { seedPlwtPoint, wipePlwtPoint, type PlwtPointFixture } from "./__fixtures__/plwt-point";

// Ни один маршрут оракула не спрашивает сессию браузера, но общая обвязка
// `exchange/api.ts` тянет Auth.js. Мок нужен, чтобы тест не поднимал весь вход.
vi.mock("@/lib/auth", () => ({ auth: async () => null }));

const PREFIX = "test_oracleapi_";
const TOKEN = "oracle-token-of-at-least-32-random-bytes";
const WRONG = `WRONG${"x".repeat(TOKEN.length - 5)}`;

let fx: PlwtPointFixture;
let sessions: typeof import("@/app/api/internal/plwt/sessions/route");
let hold: typeof import("@/app/api/internal/plwt/sessions/[id]/hold/route");
let captured: typeof import("@/app/api/internal/plwt/sessions/[id]/captured/route");
let stop: typeof import("@/app/api/internal/plwt/sessions/[id]/stop/route");
let settled: typeof import("@/app/api/internal/plwt/sessions/[id]/settled/route");
let simMeter: typeof import("@/app/api/internal/plwt/sessions/[id]/sim-meter/route");

const saved: Record<string, string | undefined> = {};

function setEnv(values: Record<string, string | undefined>) {
  for (const [key, value] of Object.entries(values)) {
    if (!(key in saved)) saved[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

interface ReqArgs {
  /** Маршрут сам берёт id из `ctx`, поэтому для POST путь не важен. */
  path?: string;
  method?: "GET" | "POST";
  token?: string | null;
  proxied?: boolean;
  body?: unknown;
  idemKey?: string | null;
}

let keyCounter = 0;

function request(args: ReqArgs): NextRequest {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (args.token !== null) headers.authorization = `Bearer ${args.token ?? TOKEN}`;
  if (args.proxied) headers["x-forwarded-for"] = "203.0.113.9";
  if (args.method !== "GET") {
    const key = args.idemKey === null ? null : (args.idemKey ?? `key-${(keyCounter += 1)}`);
    if (key) headers["idempotency-key"] = key;
  }
  return new NextRequest(`http://127.0.0.1:3000${args.path ?? "/api/internal/plwt/sessions/x"}`, {
    method: args.method ?? "POST",
    headers,
    ...(args.method === "GET" ? {} : { body: JSON.stringify(args.body ?? {}) }),
  });
}

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

async function body(response: Response) {
  return (await response.json()) as Record<string, unknown>;
}

beforeAll(async () => {
  setEnv({
    PLWT_HOLDS: "open",
    PLWT_STATION_ADDRESS: "tr5StationAddressForTests",
    PLWT_ORACLE_TOKEN_SHA256: createHash("sha256").update(TOKEN).digest("hex"),
    PLWT_MIN_KWH: "2",
    PLWT_SIM_POINT_ID: undefined,
  });
  await wipePlwtPoint(PREFIX);
  sessions = await import("@/app/api/internal/plwt/sessions/route");
  hold = await import("@/app/api/internal/plwt/sessions/[id]/hold/route");
  captured = await import("@/app/api/internal/plwt/sessions/[id]/captured/route");
  stop = await import("@/app/api/internal/plwt/sessions/[id]/stop/route");
  settled = await import("@/app/api/internal/plwt/sessions/[id]/settled/route");
  simMeter = await import("@/app/api/internal/plwt/sessions/[id]/sim-meter/route");
});

beforeEach(async () => {
  await prisma.idempotencyRecord.deleteMany({ where: { userKey: "plwt-oracle" } });
  await wipePlwtPoint(PREFIX);
  fx = await seedPlwtPoint(PREFIX);
  setEnv({ PLWT_SIM_POINT_ID: undefined });
});

afterAll(async () => {
  await prisma.idempotencyRecord.deleteMany({ where: { userKey: "plwt-oracle" } });
  await wipePlwtPoint(PREFIX);
  setEnv(saved);
});

async function newSession(requestedKwh = 10) {
  return createSession({
    pointId: fx.pointId,
    connectorId: fx.connectorId,
    requestedKwh,
    actorUserId: fx.ownerUserId,
  });
}

const holdBody = (extra: Record<string, unknown> = {}) => ({
  holdId: "hold-A",
  payer: "tr5PayerAddressOfTheDriver",
  amountUnits: 10_000,
  expiresAt: Date.now() + 3_600_000,
  block: 7_112_884,
  txIndex: 3,
  eventIndex: 1,
  ...extra,
});

describe("доступ — раздел 5.0", () => {
  it("снаружи через nginx — 403 даже с верным токеном", async () => {
    const list = await sessions.GET(
      request({ path: "/api/internal/plwt/sessions", method: "GET", proxied: true }),
    );
    expect(list.status).toBe(403);

    const session = await newSession();
    const posted = await hold.POST(
      request({ body: holdBody(), proxied: true }),
      ctx(session.id),
    );
    expect(posted.status).toBe(403);
    // И ничего не произошло: удержание не принято.
    expect((await readSession(session.id))?.status).toBe("AWAITING_HOLD");
  });

  it("локально без токена — 401", async () => {
    const list = await sessions.GET(
      request({ path: "/api/internal/plwt/sessions", method: "GET", token: null }),
    );
    expect(list.status).toBe(401);
  });

  it("неверный токен той же длины — 401", async () => {
    expect(WRONG.length).toBe(TOKEN.length);
    const list = await sessions.GET(
      request({ path: "/api/internal/plwt/sessions", method: "GET", token: WRONG }),
    );
    expect(list.status).toBe(401);
  });

  it("верный токен локально — 200", async () => {
    const session = await newSession();
    const list = await sessions.GET(
      request({ path: "/api/internal/plwt/sessions?status=awaiting", method: "GET" }),
    );
    expect(list.status).toBe(200);
    const payload = (await body(list)).sessions as { id: string }[];
    expect(payload.map((s) => s.id)).toContain(session.id);
  });

  it("закрытый гейт — 503 на всех шести", async () => {
    setEnv({ PLWT_HOLDS: undefined });
    try {
      const session = await newSession();
      const calls = [
        sessions.GET(request({ path: "/api/internal/plwt/sessions", method: "GET" })),
        hold.POST(request({ body: holdBody() }), ctx(session.id)),
        captured.POST(request({ body: { capturedUnits: 1, block: 1, tx: "1-0" } }), ctx(session.id)),
        stop.POST(request({ body: { reason: "x" } }), ctx(session.id)),
        settled.POST(
          request({
            body: { capturedUnits: 0, refundedUnits: 0, closeBlock: 1, closeTx: "1-0", closeReason: "Expired" },
          }),
          ctx(session.id),
        ),
        simMeter.POST(request({ body: { kwhTotal: 1, powerKw: 1 } }), ctx(session.id)),
      ];
      for (const response of await Promise.all(calls)) {
        expect(response.status).toBe(503);
      }
    } finally {
      setEnv({ PLWT_HOLDS: "open" });
    }
  });
});

describe("GET /sessions", () => {
  it("awaiting и live разбираются по отдельности", async () => {
    const waiting = await newSession();
    const live = await newSession();
    await acceptHold({
      sessionId: live.id,
      holdId: "hold-live",
      payer: "tr5X",
      amountUnits: BigInt(10_000),
      expiresAt: new Date(Date.now() + 3_600_000),
      block: BigInt(1),
      txIndex: 0,
      eventIndex: 0,
    });

    const awaiting = (await body(
      await sessions.GET(request({ path: "/api/internal/plwt/sessions?status=awaiting", method: "GET" })),
    )).sessions as { id: string }[];
    expect(awaiting.map((s) => s.id)).toEqual(expect.arrayContaining([waiting.id]));
    expect(awaiting.map((s) => s.id)).not.toContain(live.id);

    const running = (await body(
      await sessions.GET(request({ path: "/api/internal/plwt/sessions?status=live", method: "GET" })),
    )).sessions as { id: string }[];
    expect(running.map((s) => s.id)).toEqual(expect.arrayContaining([live.id]));
  });

  it("неизвестное слово в status — 400", async () => {
    const response = await sessions.GET(
      request({ path: "/api/internal/plwt/sessions?status=everything", method: "GET" }),
    );
    expect(response.status).toBe(400);
  });

  it("кода сессии в ответе нет", async () => {
    const session = await newSession();
    const response = await sessions.GET(
      request({ path: "/api/internal/plwt/sessions?status=awaiting", method: "GET" }),
    );
    expect(JSON.stringify(await body(response))).not.toContain(session.code);
  });
});

describe("POST /sessions/:id/hold", () => {
  it("200 и план", async () => {
    const session = await newSession(10);
    const response = await hold.POST(
      request({ body: holdBody({ amountUnits: 7_500 }) }),
      ctx(session.id),
    );
    expect(response.status).toBe(200);
    expect(await body(response)).toMatchObject({ accepted: true, plannedKwh: "7.500" });
  });

  it("409 с поводом на второе удержание", async () => {
    const session = await newSession();
    await hold.POST(request({ body: holdBody() }), ctx(session.id));
    const response = await hold.POST(
      request({ body: holdBody({ holdId: "hold-B" }) }),
      ctx(session.id),
    );
    expect(response.status).toBe(409);
    expect(await body(response)).toMatchObject({ accepted: false, reason: "not-awaiting" });
  });

  it("409 below-min", async () => {
    const session = await newSession();
    const response = await hold.POST(
      request({ body: holdBody({ amountUnits: 1_999 }) }),
      ctx(session.id),
    );
    expect(response.status).toBe(409);
    expect(await body(response)).toMatchObject({ reason: "below-min" });
  });

  it("без Idempotency-Key — 400 (§15)", async () => {
    const session = await newSession();
    const response = await hold.POST(
      request({ body: holdBody(), idemKey: null }),
      ctx(session.id),
    );
    expect(response.status).toBe(400);
    expect((await readSession(session.id))?.status).toBe("AWAITING_HOLD");
  });

  it("тот же ключ и то же тело — тот же ответ, без второго приёма", async () => {
    const session = await newSession();
    // Тело одно и то же до байта: `holdBody()` дважды дало бы разный
    // `expiresAt`, а это по §15 уже другой запрос с тем же ключом.
    const body = holdBody();
    const first = await hold.POST(request({ body, idemKey: "same" }), ctx(session.id));
    const second = await hold.POST(request({ body, idemKey: "same" }), ctx(session.id));
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.headers.get("Idempotency-Replayed")).toBe("true");
    const journal = await prisma.auditLog.count({
      where: { entityId: session.id, action: "plwt.hold.accepted" },
    });
    expect(journal).toBe(1);
  });

  it("тот же ключ с другим телом — 409 по §15", async () => {
    const session = await newSession();
    await hold.POST(request({ body: holdBody(), idemKey: "reused" }), ctx(session.id));
    const response = await hold.POST(
      request({ body: holdBody({ amountUnits: 9_000 }), idemKey: "reused" }),
      ctx(session.id),
    );
    expect(response.status).toBe(409);
  });

  it("кривое тело — 422", async () => {
    const session = await newSession();
    const response = await hold.POST(
      request({ body: { holdId: 5 } }),
      ctx(session.id),
    );
    expect(response.status).toBe(422);
  });
});

describe("POST /sessions/:id/captured, /stop, /settled", () => {
  async function live() {
    const session = await newSession();
    await hold.POST(request({ body: holdBody() }), ctx(session.id));
    return session;
  }

  it("списание растёт, меньшее — 409", async () => {
    const session = await live();
    const first = await captured.POST(
      request({ body: { capturedUnits: 3_000, block: 2, tx: "2-0" } }),
      ctx(session.id),
    );
    expect(first.status).toBe(200);
    const back = await captured.POST(
      request({ body: { capturedUnits: 2_000, block: 3, tx: "3-0" } }),
      ctx(session.id),
    );
    expect(back.status).toBe(409);
  });

  it("остановка идемпотентна", async () => {
    const session = await live();
    const first = await stop.POST(
      request({ body: { reason: "oracle:hold-expiring" } }),
      ctx(session.id),
    );
    expect(first.status).toBe(200);
    const again = await stop.POST(request({ body: { reason: "again" } }), ctx(session.id));
    expect(again.status).toBe(200);
    expect((await readSession(session.id))?.closeReason).toBe("oracle:hold-expiring");
  });

  it("расчёт закрывает сеанс и выдаёт чек", async () => {
    const session = await live();
    await stop.POST(request({ body: { reason: "button" } }), ctx(session.id));
    const response = await settled.POST(
      request({
        body: {
          capturedUnits: 0,
          refundedUnits: 10_000,
          closeBlock: 7_112_999,
          closeTx: "11-0",
          closeReason: "Closed",
        },
      }),
      ctx(session.id),
    );
    expect(response.status).toBe(200);
    const payload = await body(response);
    expect(payload.session).toMatchObject({ status: "SETTLED" });
    expect(payload.receipt).toMatchObject({ refundedPlwt: "10.000", closeTx: "11-0" });
  });

  it("closeReason кроме Closed и Expired — 422", async () => {
    const session = await live();
    const response = await settled.POST(
      request({
        body: {
          capturedUnits: 0,
          refundedUnits: 0,
          closeBlock: 1,
          closeTx: "1-0",
          closeReason: "Whatever",
        },
      }),
      ctx(session.id),
    );
    expect(response.status).toBe(422);
  });
});

describe("POST /sessions/:id/sim-meter", () => {
  it("403, пока PLWT_SIM_POINT_ID пуст", async () => {
    const session = await newSession();
    await hold.POST(request({ body: holdBody() }), ctx(session.id));
    const response = await simMeter.POST(
      request({ body: { kwhTotal: 1, powerKw: 11 } }),
      ctx(session.id),
    );
    expect(response.status).toBe(403);
  });

  it("403 на сеансе, который не имитация", async () => {
    const session = await newSession();
    await hold.POST(request({ body: holdBody() }), ctx(session.id));
    setEnv({ PLWT_SIM_POINT_ID: fx.pointId });
    const response = await simMeter.POST(
      request({ body: { kwhTotal: 1, powerKw: 11 } }),
      ctx(session.id),
    );
    expect(response.status).toBe(403);
  });

  it("весь путь: hold → sim-meter → captured → stop → settled", async () => {
    setEnv({ PLWT_SIM_POINT_ID: fx.pointId });
    const session = await newSession(10);
    expect(session.simulated).toBe(true);

    expect(
      (await hold.POST(request({ body: holdBody() }), ctx(session.id))).status,
    ).toBe(200);
    expect(
      (
        await simMeter.POST(
          request({ body: { kwhTotal: 4.25, powerKw: 22 } }),
          ctx(session.id),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await captured.POST(
          request({ body: { capturedUnits: 4_250, block: 5, tx: "5-0" } }),
          ctx(session.id),
        )
      ).status,
    ).toBe(200);
    expect(
      (await stop.POST(request({ body: { reason: "button" } }), ctx(session.id))).status,
    ).toBe(200);

    const final = await settled.POST(
      request({
        body: {
          capturedUnits: 4_250,
          refundedUnits: 5_750,
          closeBlock: 7_112_999,
          closeTx: "11-0",
          closeReason: "Closed",
        },
      }),
      ctx(session.id),
    );
    expect(final.status).toBe(200);
    const payload = await body(final);
    expect(payload.receipt).toMatchObject({
      deliveredKwh: "4.250",
      capturedPlwt: "4.250",
      refundedPlwt: "5.750",
      simulated: true,
    });
  });

  it("мощность выше разъёма — 409", async () => {
    setEnv({ PLWT_SIM_POINT_ID: fx.pointId });
    const session = await newSession();
    await hold.POST(request({ body: holdBody() }), ctx(session.id));
    const response = await simMeter.POST(
      request({ body: { kwhTotal: 1, powerKw: 50 } }),
      ctx(session.id),
    );
    expect(response.status).toBe(409);
  });
});
