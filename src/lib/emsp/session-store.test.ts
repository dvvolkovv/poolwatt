import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { FeatureClosedError } from "@/lib/exchange/gates";
import { prisma } from "@/lib/prisma";

import { InvalidTransitionError } from "./session-state";
import { ingestCdr, openSession, updateSession } from "./session-store";

const HUB = "session-store-test";
const PREFIX = "session-store-";

const OPEN_ENV = {
  HUB_ROAMING: "open",
  EMSP_PROVIDER_ID: "SK-PWT",
  HUB_OICP_URL: "https://service.hubject.com",
  HUB_OICP_TOKEN: "secret-token",
};

let userId = "";

const EVSE_ID = "SK*ABC*E1001";

function cdrInput(over: Record<string, unknown> = {}) {
  return {
    hubId: HUB,
    cdrId: "CDR-1",
    sessionId: "S-1",
    evseId: EVSE_ID,
    currency: "EUR",
    totalEnergyKwh: 30,
    totalTimeSec: 1800,
    totalParkingSec: 0,
    cpoTotal: 17.7,
    vatAmount: 2.95,
    periods: [{ startedAt: "2026-12-19T10:00:00.000Z", energyKwh: 30, durationSec: 1800 }],
    startedAt: new Date("2026-12-19T10:00:00.000Z"),
    endedAt: new Date("2026-12-19T10:30:00.000Z"),
    ...over,
  };
}

async function openStarted() {
  const { session } = await openSession(
    {
      hubId: HUB,
      sessionId: "S-1",
      userId,
      evseId: EVSE_ID,
      currency: "EUR",
      holdAmount: 23,
      quote: { cpoTotal: 17.7, holdAmount: 23 },
    },
    OPEN_ENV,
  );
  return session;
}

async function cleanup() {
  await prisma.roamingCdr.deleteMany({ where: { hubId: HUB } });
  await prisma.roamingSession.deleteMany({ where: { hubId: HUB } });
  await prisma.hubMessage.deleteMany({ where: { hubId: HUB } });
  await prisma.auditLog.deleteMany({ where: { actor: `hub:${HUB}` } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

beforeEach(async () => {
  await cleanup();
  const user = await prisma.user.create({
    data: { username: `${PREFIX}driver`, passwordHash: null },
  });
  userId = user.id;
});

afterAll(cleanup);

describe("openSession", () => {
  it("при закрытом гейте не заводит сеанс", async () => {
    await expect(
      openSession({ hubId: HUB, sessionId: "S-1", userId, evseId: EVSE_ID }, {}),
    ).rejects.toBeInstanceOf(FeatureClosedError);
    expect(await prisma.roamingSession.count({ where: { hubId: HUB } })).toBe(0);
  });

  it("заводит сеанс в состоянии STARTING со снимком расчёта", async () => {
    const session = await openStarted();
    expect(session.status).toBe("STARTING");
    expect(Number(session.holdAmount)).toBe(23);
    expect(session.quote).toMatchObject({ cpoTotal: 17.7 });
  });

  it("повтор того же session_id второго сеанса не делает", async () => {
    const first = await openStarted();
    const again = await openSession(
      { hubId: HUB, sessionId: "S-1", userId, evseId: EVSE_ID, holdAmount: 23 },
      OPEN_ENV,
    );

    expect(again.duplicate).toBe(true);
    expect(again.session.id).toBe(first.id);
    expect(await prisma.roamingSession.count({ where: { hubId: HUB } })).toBe(1);
  });

  it("одновременные доставки одного старта дают один сеанс", async () => {
    const both = await Promise.all([
      openSession({ hubId: HUB, sessionId: "S-9", userId, evseId: EVSE_ID }, OPEN_ENV),
      openSession({ hubId: HUB, sessionId: "S-9", userId, evseId: EVSE_ID }, OPEN_ENV),
    ]);

    expect(both[0].session.id).toBe(both[1].session.id);
    expect(await prisma.roamingSession.count({ where: { hubId: HUB, sessionId: "S-9" } })).toBe(1);
  });
});

describe("updateSession", () => {
  it("принятый старт двигает сеанс в CHARGING", async () => {
    await openStarted();
    const session = await updateSession(
      { hubId: HUB, sessionId: "S-1", event: "startAccepted" },
      OPEN_ENV,
    );
    expect(session.status).toBe("CHARGING");
    expect(session.startedAt).toBeInstanceOf(Date);
  });

  it("ход зарядки пишет кВт·ч и текущую стоимость", async () => {
    await openStarted();
    await updateSession({ hubId: HUB, sessionId: "S-1", event: "startAccepted" }, OPEN_ENV);
    const session = await updateSession(
      { hubId: HUB, sessionId: "S-1", energyKwh: 12.5, runningCost: 7.4 },
      OPEN_ENV,
    );

    expect(Number(session.energyKwh)).toBe(12.5);
    expect(Number(session.runningCost)).toBe(7.4);
    expect(session.status).toBe("CHARGING");
  });

  it("недопустимый переход отвергается", async () => {
    await openStarted();
    await expect(
      updateSession({ hubId: HUB, sessionId: "S-1", event: "extraCharged" }, OPEN_ENV),
    ).rejects.toBeInstanceOf(InvalidTransitionError);
  });

  it("повтор того же события состояние не двигает", async () => {
    await openStarted();
    await updateSession({ hubId: HUB, sessionId: "S-1", event: "startAccepted" }, OPEN_ENV);
    const again = await updateSession(
      { hubId: HUB, sessionId: "S-1", event: "startAccepted" },
      OPEN_ENV,
    );
    expect(again.status).toBe("CHARGING");
  });

  it("отказ станции отпускает холд и закрывает сеанс", async () => {
    await openStarted();
    const session = await updateSession(
      { hubId: HUB, sessionId: "S-1", event: "startRejected", closeReason: "EVSE_OCCUPIED" },
      OPEN_ENV,
    );
    expect(session.status).toBe("FAILED");
    expect(session.closeReason).toBe("EVSE_OCCUPIED");
    expect(session.endedAt).toBeInstanceOf(Date);
  });
});

describe("ingestCdr", () => {
  it("при закрытом гейте CDR не принимается", async () => {
    await expect(ingestCdr(cdrInput(), {})).rejects.toBeInstanceOf(FeatureClosedError);
    expect(await prisma.roamingCdr.count({ where: { hubId: HUB } })).toBe(0);
  });

  it("пишет CDR, переводит сеанс в SETTLED и оставляет строку в AuditLog", async () => {
    await openStarted();
    await updateSession({ hubId: HUB, sessionId: "S-1", event: "startAccepted" }, OPEN_ENV);

    const result = await ingestCdr(cdrInput(), OPEN_ENV);

    expect(result.duplicate).toBe(false);
    expect(result.conflict).toBe(false);
    expect(result.money).toBe("capture");
    expect(result.session?.status).toBe("SETTLED");
    expect(Number(result.cdr.cpoTotal)).toBe(17.7);

    const audit = await prisma.auditLog.findMany({
      where: { actor: `hub:${HUB}`, action: "roaming.cdr.received" },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0].entityId).toBe(result.cdr.id);
  });

  it("сохраняет разбивку расчёта рядом с итогом", async () => {
    // В OICP оператор сумм не присылает вовсе: цену считает наш движок, и
    // строка расчёта — единственное, по чему потом разбирают спор.
    await openStarted();
    const result = await ingestCdr(
      cdrInput({
        breakdown: {
          tariffId: "SK*ABC:AC",
          currency: "EUR",
          cpoTotal: 17.7,
          lines: [{ type: "ENERGY", quantity: 30, unitPrice: 0.59, amount: 17.7 }],
        },
      }),
      OPEN_ENV,
    );

    const stored = await prisma.roamingCdr.findUnique({ where: { id: result.cdr.id } });
    expect((stored?.breakdown as { tariffId?: string } | null)?.tariffId).toBe("SK*ABC:AC");
  });

  it("итог больше холда оставляет сеанс в PAYMENT_DUE", async () => {
    await openStarted();
    await updateSession({ hubId: HUB, sessionId: "S-1", event: "startAccepted" }, OPEN_ENV);

    const result = await ingestCdr(cdrInput({ cpoTotal: 41.2 }), OPEN_ENV);

    expect(result.session?.status).toBe("PAYMENT_DUE");
    expect(result.money).toBe("none");
  });

  it("повтор того же CDR с той же суммой ничего не удваивает", async () => {
    await openStarted();
    await ingestCdr(cdrInput(), OPEN_ENV);
    const again = await ingestCdr(cdrInput(), OPEN_ENV);

    expect(again.duplicate).toBe(true);
    expect(again.conflict).toBe(false);
    expect(await prisma.roamingCdr.count({ where: { hubId: HUB } })).toBe(1);
    expect(
      await prisma.auditLog.count({
        where: { actor: `hub:${HUB}`, action: "roaming.cdr.received" },
      }),
    ).toBe(1);
  });

  it("тот же CDR с другой суммой — расхождение, первая запись цела", async () => {
    await openStarted();
    const first = await ingestCdr(cdrInput(), OPEN_ENV);
    const second = await ingestCdr(cdrInput({ cpoTotal: 25.4 }), OPEN_ENV);

    expect(second.conflict).toBe(true);
    expect(Number(second.cdr.cpoTotal)).toBe(17.7);
    expect(second.cdr.id).toBe(first.cdr.id);

    const conflicts = await prisma.auditLog.findMany({
      where: { actor: `hub:${HUB}`, action: "roaming.cdr.conflict" },
    });
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].after).toMatchObject({ cpoTotal: "25.4" });
  });

  it("одновременная доставка одного CDR списывает один раз", async () => {
    await openStarted();
    const both = await Promise.all([
      ingestCdr(cdrInput(), OPEN_ENV),
      ingestCdr(cdrInput(), OPEN_ENV),
    ]);

    expect(both.filter((r) => r.duplicate)).toHaveLength(1);
    expect(await prisma.roamingCdr.count({ where: { hubId: HUB } })).toBe(1);
    expect(
      await prisma.auditLog.count({
        where: { actor: `hub:${HUB}`, action: "roaming.cdr.received" },
      }),
    ).toBe(1);
  });

  it("CDR без известного сеанса всё равно сохраняется", async () => {
    // Итоговая запись — основание списания; потерять её из-за того, что старт
    // не доехал, нельзя. Сеанса нет — строка ложится без связи.
    const result = await ingestCdr(cdrInput({ sessionId: "S-UNKNOWN" }), OPEN_ENV);
    expect(result.cdr.sessionRowId).toBeNull();
    expect(result.session).toBeNull();
  });

  it("CDR во время зарядки сам закрывает сеанс", async () => {
    await openStarted();
    await updateSession({ hubId: HUB, sessionId: "S-1", event: "startAccepted" }, OPEN_ENV);
    const result = await ingestCdr(cdrInput(), OPEN_ENV);
    expect(result.session?.status).toBe("SETTLED");
  });
});
