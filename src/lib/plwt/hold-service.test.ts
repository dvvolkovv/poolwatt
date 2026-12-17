// Сеанс PLWT — поручение 2026-12-15, разделы 4 и 5.
//
// База настоящая: решения здесь принимаются под блокировкой строки, и мок
// такой тест не проверит (см. `hold-race.test.ts` рядом).

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";
import {
  PAY_WINDOW_MINUTES,
  PlwtSessionError,
  acceptHold,
  createSession,
  expireUnpaidSessions,
  listSessions,
  oracleView,
  readSession,
  recordCaptured,
  requestStop,
  settleSession,
  simMeter,
  stallPlwtSessions,
} from "./hold-service";
import { seedPlwtPoint, wipePlwtPoint, type PlwtPointFixture } from "./__fixtures__/plwt-point";

// Шина Redis в тестах мёртвая (сторож src/lib/testing/test-env-guard.ts, 17.12): без подмены
// publish ioredis ждёт соединения до таймаута теста. Подмена — как в e2e-flow.test.ts, и
// вызовы записываются: что терминал узнаёт о сеансе, тоже проверяется (describe «терминалу»).
const published: { channel: string; type: string; data: Record<string, unknown> }[] = [];
vi.mock("@/lib/exchange/realtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/exchange/realtime")>()),
  publish: async (channel: string, type: string, data: Record<string, unknown>) => {
    published.push({ channel, type, data });
    return true;
  },
}));

const PREFIX = "test_plwt_";

let fx: PlwtPointFixture;

/** Окружение с открытым гейтом: гейт проверяют маршруты, а не сервис. */
function env(extra: Record<string, string | undefined> = {}) {
  return {
    PLWT_HOLDS: "open",
    PLWT_STATION_ADDRESS: "tr5Station",
    PLWT_ORACLE_TOKEN_SHA256: "a".repeat(64),
    PLWT_MIN_KWH: "2",
    ...extra,
  };
}

async function newSession(requestedKwh = 10, extra: Record<string, string | undefined> = {}) {
  return createSession({
    pointId: fx.pointId,
    connectorId: fx.connectorId,
    requestedKwh,
    actorUserId: fx.ownerUserId,
    env: env(extra),
  });
}

beforeAll(async () => {
  await wipePlwtPoint(PREFIX);
});

beforeEach(async () => {
  published.length = 0;
  await wipePlwtPoint(PREFIX);
  fx = await seedPlwtPoint(PREFIX);
});

afterAll(async () => {
  await wipePlwtPoint(PREFIX);
});

describe("createSession", () => {
  it("ждёт удержания, плана ещё нет", async () => {
    const session = await newSession(10);
    expect(session.status).toBe("AWAITING_HOLD");
    expect(session.plannedKwh).toBe("0.000");
    expect(session.requestedKwh).toBe("10.000");
    expect(session.deliveredKwh).toBe("0.000");
    expect(session.heldUnits).toBe("0");
  });

  it("код одноразовый, а sessionRef — его blake2b", async () => {
    const a = await newSession();
    const b = await newSession();
    expect(a.code).toMatch(/^[A-Za-z0-9]{16}$/);
    expect(a.code).not.toBe(b.code);
    expect(a.sessionRef).toMatch(/^0x[0-9a-f]{64}$/);
    expect(a.sessionRef).not.toBe(b.sessionRef);
  });

  it("срок оплаты — десять минут от создания", async () => {
    const session = await newSession();
    const created = new Date(session.createdAt).getTime();
    const expires = new Date(session.payExpiresAt).getTime();
    expect(expires - created).toBe(PAY_WINDOW_MINUTES * 60_000);
  });

  it("меньше минимума и больше пятидесяти — отказ", async () => {
    await expect(newSession(1.9)).rejects.toThrow(PlwtSessionError);
    await expect(newSession(50.1)).rejects.toThrow(PlwtSessionError);
    await expect(newSession(2)).resolves.toBeTruthy();
    await expect(newSession(50)).resolves.toBeTruthy();
  });

  it("минимум берётся из окружения", async () => {
    await expect(newSession(2, { PLWT_MIN_KWH: "5" })).rejects.toThrow(/5/);
  });

  it("больше трёх знаков в кВт·ч не бывает: единицу сеть не дробит", async () => {
    await expect(newSession(10.0001)).rejects.toThrow(PlwtSessionError);
  });

  it("разъём чужого пункта — отказ", async () => {
    await expect(
      createSession({
        pointId: fx.pointId,
        connectorId: fx.otherConnectorId,
        requestedKwh: 10,
        actorUserId: fx.ownerUserId,
        env: env(),
      }),
    ).rejects.toThrow(PlwtSessionError);
  });

  it("имитация — только на пункте из PLWT_SIM_POINT_ID", async () => {
    const plain = await newSession();
    expect(plain.simulated).toBe(false);
    const sim = await newSession(10, { PLWT_SIM_POINT_ID: fx.pointId });
    expect(sim.simulated).toBe(true);
    const foreign = await newSession(10, { PLWT_SIM_POINT_ID: fx.otherPointId });
    expect(foreign.simulated).toBe(false);
  });

  it("пишет в журнал", async () => {
    const session = await newSession();
    const entries = await prisma.auditLog.findMany({
      where: { entity: "PlwtChargeSession", entityId: session.id },
    });
    expect(entries.map((e) => e.action)).toContain("plwt.session.created");
  });
});

describe("listSessions", () => {
  it("awaiting и live — разные списки", async () => {
    const waiting = await newSession();
    const live = await newSession();
    await acceptHold(hold(live.id, { amountUnits: BigInt(10_000) }));

    const awaiting = await listSessions({ statuses: ["AWAITING_HOLD"] });
    expect(awaiting.map((s) => s.id)).toContain(waiting.id);
    expect(awaiting.map((s) => s.id)).not.toContain(live.id);

    const running = await listSessions({ statuses: ["ACTIVE", "FINISHING"] });
    expect(running.map((s) => s.id)).toContain(live.id);
    expect(running.map((s) => s.id)).not.toContain(waiting.id);
  });

  it("кода сессии оракулу не отдаёт: это платёжный реквизит водителя", async () => {
    const session = await newSession();
    const [row] = (await listSessions({ statuses: ["AWAITING_HOLD"] })).filter(
      (s) => s.id === session.id,
    );
    // Терминалу код нужен — он рисует его под QR; оракулу нет, он ищет
    // сессию по `sessionRef`. Поэтому ответ оракулу собирает `oracleView`.
    expect(row.code).toBe(session.code);
    expect(JSON.stringify(oracleView(row))).not.toContain(session.code);
    expect(oracleView(row).sessionRef).toBe(session.sessionRef);
  });

  it("мощность разъёма — чтобы оракул понимал, сколько ждать", async () => {
    const session = await newSession();
    const [row] = (await listSessions({ statuses: ["AWAITING_HOLD"] })).filter(
      (s) => s.id === session.id,
    );
    expect(row.connectorPowerKw).toBe(22);
  });
});

function hold(
  sessionId: string,
  extra: Partial<Parameters<typeof acceptHold>[0]> = {},
): Parameters<typeof acceptHold>[0] {
  return {
    sessionId,
    holdId: "hold-1",
    payer: "tr5PayerAddress",
    amountUnits: BigInt(20_000),
    expiresAt: new Date(Date.now() + 60 * 60_000),
    block: BigInt(7_112_884),
    txIndex: 3,
    eventIndex: 1,
    env: env(),
    ...extra,
  };
}

describe("acceptHold", () => {
  it("принимает и считает план", async () => {
    const session = await newSession(10);
    const verdict = await acceptHold(hold(session.id, { amountUnits: BigInt(7_500) }));
    expect(verdict).toEqual({ accepted: true, plannedKwh: "7.500" });

    const after = await readSession(session.id);
    expect(after?.status).toBe("ACTIVE");
    expect(after?.heldUnits).toBe("7500");
    expect(after?.payer).toBe("tr5PayerAddress");
    expect(after?.startedAt).not.toBeNull();
  });

  it("план не больше запрошенного", async () => {
    const session = await newSession(10);
    const verdict = await acceptHold(hold(session.id, { amountUnits: BigInt(40_000) }));
    expect(verdict).toEqual({ accepted: true, plannedKwh: "10.000" });
  });

  it("второе удержание на ту же сессию — not-awaiting", async () => {
    const session = await newSession();
    await acceptHold(hold(session.id));
    expect(await acceptHold(hold(session.id, { holdId: "hold-2" }))).toEqual({
      accepted: false,
      reason: "not-awaiting",
    });
  });

  it("тот же holdId второй раз — тоже not-awaiting, а не двойной приём", async () => {
    const session = await newSession();
    await acceptHold(hold(session.id));
    expect(await acceptHold(hold(session.id))).toEqual({
      accepted: false,
      reason: "not-awaiting",
    });
  });

  it("после срока оплаты — pay-expired", async () => {
    const session = await newSession();
    await prisma.plwtChargeSession.update({
      where: { id: session.id },
      data: { payExpiresAt: new Date(Date.now() - 1000) },
    });
    expect(await acceptHold(hold(session.id))).toEqual({
      accepted: false,
      reason: "pay-expired",
    });
  });

  it("меньше минимума — below-min", async () => {
    const session = await newSession();
    expect(await acceptHold(hold(session.id, { amountUnits: BigInt(1_999) }))).toEqual({
      accepted: false,
      reason: "below-min",
    });
    const after = await readSession(session.id);
    expect(after?.status).toBe("AWAITING_HOLD");
    expect(after?.holdId).toBeNull();
  });

  it("несуществующая сессия — not-awaiting, а не падение", async () => {
    expect(await acceptHold(hold("nope"))).toEqual({
      accepted: false,
      reason: "not-awaiting",
    });
  });

  it("помнит блок и номер транзакции открытия", async () => {
    const session = await newSession();
    await acceptHold(hold(session.id));
    const after = await readSession(session.id);
    expect(after?.openBlock).toBe("7112884");
    expect(after?.openTx).toBe("3-1");
  });
});

describe("recordCaptured", () => {
  it("растёт", async () => {
    const session = await newSession();
    await acceptHold(hold(session.id));
    await recordCaptured({ sessionId: session.id, capturedUnits: BigInt(1_000), block: BigInt(1), tx: "1-0" });
    expect((await readSession(session.id))?.capturedUnits).toBe("1000");
    await recordCaptured({ sessionId: session.id, capturedUnits: BigInt(3_000), block: BigInt(2), tx: "2-0" });
    expect((await readSession(session.id))?.capturedUnits).toBe("3000");
  });

  it("меньшее — отказ", async () => {
    const session = await newSession();
    await acceptHold(hold(session.id));
    await recordCaptured({ sessionId: session.id, capturedUnits: BigInt(3_000), block: BigInt(1), tx: "1-0" });
    await expect(
      recordCaptured({ sessionId: session.id, capturedUnits: BigInt(2_000), block: BigInt(2), tx: "2-0" }),
    ).rejects.toMatchObject({ code: "captured-not-growing" });
  });

  it("больше удержанного — отказ: сеть столько не даст", async () => {
    const session = await newSession();
    await acceptHold(hold(session.id, { amountUnits: BigInt(5_000) }));
    await expect(
      recordCaptured({ sessionId: session.id, capturedUnits: BigInt(5_001), block: BigInt(1), tx: "1-0" }),
    ).rejects.toMatchObject({ code: "captured-above-hold" });
  });
});

describe("requestStop", () => {
  it("останавливает и повторяется без вреда", async () => {
    const session = await newSession();
    await acceptHold(hold(session.id));
    const stopped = await requestStop({ sessionId: session.id, reason: "oracle:hold-expiring" });
    expect(stopped.status).toBe("FINISHING");
    expect(stopped.closeReason).toBe("oracle:hold-expiring");

    const again = await requestStop({ sessionId: session.id, reason: "button" });
    expect(again.status).toBe("FINISHING");
    // Первая причина не переписывается: остановил тот, кто остановил первым.
    expect(again.closeReason).toBe("oracle:hold-expiring");
  });

  it("сеанс, который ещё ждёт оплаты, останавливать нечего", async () => {
    const session = await newSession();
    await expect(
      requestStop({ sessionId: session.id, reason: "button" }),
    ).rejects.toMatchObject({ code: "not-live" });
  });
});

describe("simMeter", () => {
  async function simSession(requestedKwh = 10) {
    const session = await createSession({
      pointId: fx.pointId,
      connectorId: fx.connectorId,
      requestedKwh,
      actorUserId: fx.ownerUserId,
      env: env({ PLWT_SIM_POINT_ID: fx.pointId }),
    });
    await acceptHold(hold(session.id, { amountUnits: BigInt(requestedKwh * 1000) }));
    return session;
  }

  it("пустой PLWT_SIM_POINT_ID не совпадает с пустым pointId", async () => {
    const session = await newSession();
    await acceptHold(hold(session.id));
    await expect(
      simMeter({ sessionId: session.id, kwhTotal: 1, powerKw: 10, env: env() }),
    ).rejects.toMatchObject({ code: "sim-disabled" });
    await expect(
      simMeter({ sessionId: session.id, kwhTotal: 1, powerKw: 10, env: env({ PLWT_SIM_POINT_ID: "  " }) }),
    ).rejects.toMatchObject({ code: "sim-disabled" });
  });

  it("не-имитация отказывает даже при настроенном пункте", async () => {
    const session = await newSession();
    await acceptHold(hold(session.id));
    await expect(
      simMeter({
        sessionId: session.id,
        kwhTotal: 1,
        powerKw: 10,
        env: env({ PLWT_SIM_POINT_ID: fx.pointId }),
      }),
    ).rejects.toMatchObject({ code: "not-simulated" });
  });

  it("показания растут и двигают deliveredKwh", async () => {
    const session = await simSession();
    const e = env({ PLWT_SIM_POINT_ID: fx.pointId });
    await simMeter({ sessionId: session.id, kwhTotal: 1.5, powerKw: 11, env: e });
    expect((await readSession(session.id))?.deliveredKwh).toBe("1.500");
    await simMeter({ sessionId: session.id, kwhTotal: 4.25, powerKw: 22, env: e });
    const after = await readSession(session.id);
    expect(after?.deliveredKwh).toBe("4.250");
    expect(after?.lastMeterAt).not.toBeNull();
  });

  // Журнал показаний — строка на каждый целый кВт·ч (решение владельца 17.12 ~05:56),
  // а не на каждое показание: показания идут раз в pollMs оракула, журнал неизменяем.
  // Тип строки — явно: при распаковке Record<string, unknown> TypeScript теряет индекс, и a.kwh не виден (tsc 17.12).
  type KwhRow = Record<string, unknown> & { actor: string };
  const kwhRows = async (sessionId: string): Promise<KwhRow[]> =>
    (await prisma.auditLog.findMany({ where: { entityId: sessionId, action: "plwt.sim.kwh" } }))
      .map((row): KwhRow => ({ actor: row.actor, ...(row.after as Record<string, unknown>) }))
      .sort((a, b) => Number(a.kwh) - Number(b.kwh));

  it("журнал показаний — строка на целый кВт·ч; граница 1,999 → 2,000 даёт ровно одну", async () => {
    const session = await simSession();
    const e = env({ PLWT_SIM_POINT_ID: fx.pointId });
    const meter = (kwhTotal: number) => simMeter({ sessionId: session.id, kwhTotal, powerKw: 11, env: e });
    await meter(0.5);
    await meter(0.999);
    expect(await kwhRows(session.id)).toEqual([]);
    await meter(1);
    expect(await kwhRows(session.id)).toEqual([
      { actor: "plwt-sim", kwh: 1, deliveredKwh: "1.000", reportedKwh: "1.000", readingsSinceLast: 3 },
    ]);
    await meter(1.999);
    expect(await kwhRows(session.id)).toHaveLength(1);
    await meter(2);
    const rows = await kwhRows(session.id);
    expect(rows).toHaveLength(2);
    // С прошлой строки — показания 1,999 и 2,000; само 1,000 ушло в строку кВт·ч №1.
    expect(rows[1]).toEqual({ actor: "plwt-sim", kwh: 2, deliveredKwh: "2.000", reportedKwh: "2.000", readingsSinceLast: 2 });
  });

  it("скачок через несколько кВт·ч одним показанием — строка на каждый, число показаний у первой", async () => {
    const session = await simSession();
    const e = env({ PLWT_SIM_POINT_ID: fx.pointId });
    await simMeter({ sessionId: session.id, kwhTotal: 1.5, powerKw: 11, env: e });
    await simMeter({ sessionId: session.id, kwhTotal: 3.2, powerKw: 22, env: e });
    expect(await kwhRows(session.id)).toEqual([
      { actor: "plwt-sim", kwh: 1, deliveredKwh: "1.500", reportedKwh: "1.500", readingsSinceLast: 1 },
      { actor: "plwt-sim", kwh: 2, deliveredKwh: "3.200", reportedKwh: "3.200", readingsSinceLast: 1 },
      { actor: "plwt-sim", kwh: 3, deliveredKwh: "3.200", reportedKwh: "3.200", readingsSinceLast: 0 },
    ]);
  });

  it("срез планом виден в строке: прислано пять, выдано два", async () => {
    const session = await simSession(2);
    const e = env({ PLWT_SIM_POINT_ID: fx.pointId });
    await simMeter({ sessionId: session.id, kwhTotal: 5, powerKw: 22, env: e });
    expect(await kwhRows(session.id)).toEqual([
      { actor: "plwt-sim", kwh: 1, deliveredKwh: "2.000", reportedKwh: "5.000", readingsSinceLast: 1 },
      { actor: "plwt-sim", kwh: 2, deliveredKwh: "2.000", reportedKwh: "5.000", readingsSinceLast: 0 },
    ]);
  });

  it("отказанное и повторное показание новых строк журнала не дают", async () => {
    const session = await simSession();
    const e = env({ PLWT_SIM_POINT_ID: fx.pointId });
    await simMeter({ sessionId: session.id, kwhTotal: 2, powerKw: 11, env: e });
    expect(await kwhRows(session.id)).toHaveLength(2);
    await expect(
      simMeter({ sessionId: session.id, kwhTotal: 1, powerKw: 11, env: e }),
    ).rejects.toMatchObject({ code: "meter-not-growing" });
    await expect(
      simMeter({ sessionId: session.id, kwhTotal: 2, powerKw: 11, env: e }),
    ).rejects.toMatchObject({ code: "meter-not-growing" });
    expect(await kwhRows(session.id)).toHaveLength(2);
    expect(await prisma.auditLog.count({ where: { entityId: session.id, action: "plwt.sim.meter" } })).toBe(0);
  });

  it("то же или меньшее — отказ", async () => {
    const session = await simSession();
    const e = env({ PLWT_SIM_POINT_ID: fx.pointId });
    await simMeter({ sessionId: session.id, kwhTotal: 2, powerKw: 11, env: e });
    await expect(
      simMeter({ sessionId: session.id, kwhTotal: 2, powerKw: 11, env: e }),
    ).rejects.toMatchObject({ code: "meter-not-growing" });
    await expect(
      simMeter({ sessionId: session.id, kwhTotal: 1, powerKw: 11, env: e }),
    ).rejects.toMatchObject({ code: "meter-not-growing" });
  });

  it("мощность выше разъёма — отказ", async () => {
    const session = await simSession();
    await expect(
      simMeter({
        sessionId: session.id,
        kwhTotal: 1,
        powerKw: 22.5,
        env: env({ PLWT_SIM_POINT_ID: fx.pointId }),
      }),
    ).rejects.toMatchObject({ code: "power-above-connector" });
  });

  it("план достигнут — срезается планом и сеанс заканчивается", async () => {
    const session = await simSession(2);
    const after = await simMeter({
      sessionId: session.id,
      kwhTotal: 5,
      powerKw: 22,
      env: env({ PLWT_SIM_POINT_ID: fx.pointId }),
    });
    expect(after.deliveredKwh).toBe("2.000");
    expect(after.status).toBe("FINISHING");
    expect(after.closeReason).toBe("plan-reached");
  });

  it("остановленный сеанс показаний больше не принимает", async () => {
    const session = await simSession();
    await requestStop({ sessionId: session.id, reason: "button" });
    await expect(
      simMeter({
        sessionId: session.id,
        kwhTotal: 1,
        powerKw: 11,
        env: env({ PLWT_SIM_POINT_ID: fx.pointId }),
      }),
    ).rejects.toMatchObject({ code: "not-active" });
  });
});

describe("settleSession", () => {
  it("закрывает сеанс итогом сети", async () => {
    const session = await newSession();
    await acceptHold(hold(session.id, { amountUnits: BigInt(10_000) }));
    await requestStop({ sessionId: session.id, reason: "button" });

    const settled = await settleSession({
      sessionId: session.id,
      capturedUnits: BigInt(4_250),
      refundedUnits: BigInt(5_750),
      closeBlock: BigInt(7_112_999),
      closeTx: "11-0",
      closeReason: "Closed",
    });

    expect(settled.status).toBe("SETTLED");
    expect(settled.capturedUnits).toBe("4250");
    expect(settled.refundedUnits).toBe("5750");
    expect(settled.closeBlock).toBe("7112999");
    expect(settled.closeTx).toBe("11-0");
    expect(settled.closeReason).toBe("Closed");
    expect(settled.endedAt).not.toBeNull();
  });

  it("повтор отвечает тем же, а не считает второй раз", async () => {
    const session = await newSession();
    await acceptHold(hold(session.id));
    const args = {
      sessionId: session.id,
      capturedUnits: BigInt(1_000),
      refundedUnits: BigInt(19_000),
      closeBlock: BigInt(1),
      closeTx: "1-0",
      closeReason: "Closed" as const,
    };
    await settleSession(args);
    const again = await settleSession(args);
    expect(again.status).toBe("SETTLED");
    expect(again.capturedUnits).toBe("1000");
  });

  it("списано и возвращено вместе не больше удержанного", async () => {
    const session = await newSession();
    await acceptHold(hold(session.id, { amountUnits: BigInt(10_000) }));
    await expect(
      settleSession({
        sessionId: session.id,
        capturedUnits: BigInt(6_000),
        refundedUnits: BigInt(5_000),
        closeBlock: BigInt(1),
        closeTx: "1-0",
        closeReason: "Closed",
      }),
    ).rejects.toMatchObject({ code: "settle-above-hold" });
  });

  it("сеанс без удержания закрывать нечего", async () => {
    const session = await newSession();
    await expect(
      settleSession({
        sessionId: session.id,
        capturedUnits: BigInt(0),
        refundedUnits: BigInt(0),
        closeBlock: BigInt(1),
        closeTx: "1-0",
        closeReason: "Expired",
      }),
    ).rejects.toMatchObject({ code: "no-hold" });
  });

  it("пишет в журнал", async () => {
    const session = await newSession();
    await acceptHold(hold(session.id));
    await settleSession({
      sessionId: session.id,
      capturedUnits: BigInt(0),
      refundedUnits: BigInt(20_000),
      closeBlock: BigInt(1),
      closeTx: "1-0",
      closeReason: "Expired",
    });
    const entries = await prisma.auditLog.findMany({
      where: { entity: "PlwtChargeSession", entityId: session.id },
    });
    expect(entries.map((e) => e.action)).toEqual(
      expect.arrayContaining(["plwt.session.created", "plwt.hold.accepted", "plwt.session.settled"]),
    );
  });
});

describe("терминалу", () => {
  const sent = (type: string) => published.filter((e) => e.type === type);

  it("закрытие сеанса уходит событием plwt.settled в канал сеанса, без кода", async () => {
    const session = await newSession();
    await acceptHold(hold(session.id, { amountUnits: BigInt(10_000) }));
    await settleSession({
      sessionId: session.id,
      capturedUnits: BigInt(4_250),
      refundedUnits: BigInt(5_750),
      closeBlock: BigInt(7_112_999),
      closeTx: "11-0",
      closeReason: "Closed",
    });
    const events = sent("plwt.settled");
    expect(events).toHaveLength(1);
    expect(events[0].channel).toBe(`plwt.${session.id}`);
    const view = events[0].data.session as Record<string, unknown>;
    expect(view).toMatchObject({ id: session.id, status: "SETTLED", capturedUnits: "4250", refundedUnits: "5750" });
    expect(view).not.toHaveProperty("code");
  });

  it("показание имитатора уходит событием plwt.tick с новым deliveredKwh", async () => {
    const session = await createSession({
      pointId: fx.pointId,
      connectorId: fx.connectorId,
      requestedKwh: 10,
      actorUserId: fx.ownerUserId,
      env: env({ PLWT_SIM_POINT_ID: fx.pointId }),
    });
    await acceptHold(hold(session.id, { amountUnits: BigInt(10_000) }));
    await simMeter({ sessionId: session.id, kwhTotal: 1.5, powerKw: 11, env: env({ PLWT_SIM_POINT_ID: fx.pointId }) });
    const events = sent("plwt.tick");
    expect(events).toHaveLength(1);
    expect(events[0].channel).toBe(`plwt.${session.id}`);
    expect(events[0].data.session).toMatchObject({ id: session.id, deliveredKwh: "1.500" });
    expect(events[0].data.session).not.toHaveProperty("code");
  });
});

describe("воркер", () => {
  it("закрывает неоплаченные: денег не двигалось", async () => {
    const paid = await newSession();
    await acceptHold(hold(paid.id));
    const unpaid = await newSession();
    await prisma.plwtChargeSession.update({
      where: { id: unpaid.id },
      data: { payExpiresAt: new Date(Date.now() - 1000) },
    });

    expect(await expireUnpaidSessions()).toBe(1);
    expect((await readSession(unpaid.id))?.status).toBe("EXPIRED_UNPAID");
    expect((await readSession(unpaid.id))?.closeReason).toBe("pay-expired");
    expect((await readSession(paid.id))?.status).toBe("ACTIVE");
  });

  it("не трогает сессию, у которой срок ещё не вышел", async () => {
    await newSession();
    expect(await expireUnpaidSessions()).toBe(0);
  });

  it("останавливает застывший сеанс: пятнадцать минут без показаний", async () => {
    const stale = await newSession();
    await acceptHold(hold(stale.id));
    await prisma.plwtChargeSession.update({
      where: { id: stale.id },
      data: { startedAt: new Date(Date.now() - 16 * 60_000) },
    });
    const fresh = await newSession();
    await acceptHold(hold(fresh.id));

    expect(await stallPlwtSessions()).toBe(1);
    expect((await readSession(stale.id))?.status).toBe("FINISHING");
    expect((await readSession(stale.id))?.closeReason).toBe("stalled");
    expect((await readSession(fresh.id))?.status).toBe("ACTIVE");
  });

  it("отсчёт идёт от последнего показания, а не от начала", async () => {
    const session = await newSession();
    await acceptHold(hold(session.id));
    await prisma.plwtChargeSession.update({
      where: { id: session.id },
      data: {
        startedAt: new Date(Date.now() - 60 * 60_000),
        lastMeterAt: new Date(Date.now() - 60_000),
      },
    });
    expect(await stallPlwtSessions()).toBe(0);
    expect((await readSession(session.id))?.status).toBe("ACTIVE");
  });
});
