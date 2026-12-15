// Конкурентный случай раздела 5.2 поручения: два разных удержания на одну
// сессию одновременно — принято ровно одно.
//
// В жизни это палец в кошельке, нажавший «оплатить» дважды, и два события
// сети, которые оракул принесёт одно за другим. Второе удержание сеть вернёт
// водителю сама, но только если сайт честно сказал «не принято»: приняв оба,
// он заставил бы водителя ждать срока удержания.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { acceptHold, createSession, readSession, simMeter } from "./hold-service";
import { seedPlwtPoint, wipePlwtPoint, type PlwtPointFixture } from "./__fixtures__/plwt-point";

// Префикс не должен начинаться с чужого: `wipePlwtPoint` чистит по
// `startsWith`, и `test_plwt_` соседнего файла стёр бы и эту фикстуру.
const PREFIX = "test_holdrace_";

let fx: PlwtPointFixture;

const ENV = {
  PLWT_HOLDS: "open",
  PLWT_STATION_ADDRESS: "tr5Station",
  PLWT_ORACLE_TOKEN_SHA256: "a".repeat(64),
  PLWT_MIN_KWH: "2",
};

beforeAll(async () => {
  await wipePlwtPoint(PREFIX);
});

beforeEach(async () => {
  await wipePlwtPoint(PREFIX);
  fx = await seedPlwtPoint(PREFIX);
});

afterAll(async () => {
  await wipePlwtPoint(PREFIX);
});

async function session(env: Record<string, string> = ENV) {
  return createSession({
    pointId: fx.pointId,
    connectorId: fx.connectorId,
    requestedKwh: 10,
    actorUserId: fx.ownerUserId,
    env,
  });
}

describe("два удержания на одну сессию", () => {
  it("принято ровно одно", async () => {
    const s = await session();

    const [first, second] = await Promise.all([
      acceptHold({
        sessionId: s.id,
        holdId: "hold-A",
        payer: "tr5Alice",
        amountUnits: BigInt(6_000),
        expiresAt: new Date(Date.now() + 3_600_000),
        block: BigInt(100),
        txIndex: 1,
        eventIndex: 0,
        env: ENV,
      }),
      acceptHold({
        sessionId: s.id,
        holdId: "hold-B",
        payer: "tr5Bob",
        amountUnits: BigInt(9_000),
        expiresAt: new Date(Date.now() + 3_600_000),
        block: BigInt(100),
        txIndex: 2,
        eventIndex: 0,
        env: ENV,
      }),
    ]);

    const accepted = [first, second].filter((v) => v.accepted);
    const refused = [first, second].filter((v) => !v.accepted);
    expect(accepted).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect(refused[0]).toEqual({ accepted: false, reason: "not-awaiting" });

    // В базе — удержание победителя, и ровно оно одно.
    const after = await readSession(s.id);
    expect(after?.status).toBe("ACTIVE");
    expect(["hold-A", "hold-B"]).toContain(after?.holdId);
    expect(["6000", "9000"]).toContain(after?.heldUnits);
    const plan = accepted[0] as { accepted: true; plannedKwh: string };
    expect(after?.plannedKwh).toBe(plan.plannedKwh);
  });

  it("десять одновременных попыток — всё равно одна", async () => {
    const s = await session();
    const verdicts = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        acceptHold({
          sessionId: s.id,
          holdId: `hold-${i}`,
          payer: `tr5Payer${i}`,
          amountUnits: BigInt(3_000 + i * 100),
          expiresAt: new Date(Date.now() + 3_600_000),
          block: BigInt(100),
          txIndex: i,
          eventIndex: 0,
          env: ENV,
        }),
      ),
    );
    expect(verdicts.filter((v) => v.accepted)).toHaveLength(1);
    const journal = await prisma.auditLog.count({
      where: { entityId: s.id, action: "plwt.hold.accepted" },
    });
    expect(journal).toBe(1);
  });
});

describe("два показания имитатора разом", () => {
  it("счётчик не едет назад", async () => {
    const env = { ...ENV, PLWT_SIM_POINT_ID: fx.pointId };
    const s = await createSession({
      pointId: fx.pointId,
      connectorId: fx.connectorId,
      requestedKwh: 10,
      actorUserId: fx.ownerUserId,
      env,
    });
    await acceptHold({
      sessionId: s.id,
      holdId: "hold-A",
      payer: "tr5Alice",
      amountUnits: BigInt(10_000),
      expiresAt: new Date(Date.now() + 3_600_000),
      block: BigInt(100),
      txIndex: 1,
      eventIndex: 0,
      env,
    });

    const results = await Promise.allSettled([
      simMeter({ sessionId: s.id, kwhTotal: 5, powerKw: 22, env }),
      simMeter({ sessionId: s.id, kwhTotal: 2, powerKw: 22, env }),
    ]);
    const fulfilled = results.filter((r) => r.status === "fulfilled");
    // Меньшее показание либо отклонено, либо пришло первым — но итог
    // в любом случае больший из двух.
    expect(fulfilled.length).toBeGreaterThanOrEqual(1);
    expect((await readSession(s.id))?.deliveredKwh).toBe("5.000");
  });
});
