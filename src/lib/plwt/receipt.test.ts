// Чек §46 для зарядки за PLWT — раздел 5.5 поручения.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { acceptHold, createSession, requestStop, settleSession, simMeter } from "./hold-service";
import { buildPlwtReceipt, readPlwtReceiptByCode } from "./receipt";
import { seedPlwtPoint, wipePlwtPoint, type PlwtPointFixture } from "./__fixtures__/plwt-point";

const PREFIX = "test_plwtreceipt_";

let fx: PlwtPointFixture;

function env(extra: Record<string, string> = {}) {
  return {
    PLWT_HOLDS: "open",
    PLWT_STATION_ADDRESS: "tr5Station",
    PLWT_ORACLE_TOKEN_SHA256: "a".repeat(64),
    PLWT_MIN_KWH: "2",
    ...extra,
  };
}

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

/** Полный путь: создана → удержание → показания → остановка → расчёт. */
async function settled(simulated = true) {
  const e = env(simulated ? { PLWT_SIM_POINT_ID: fx.pointId } : {});
  const session = await createSession({
    pointId: fx.pointId,
    connectorId: fx.connectorId,
    requestedKwh: 10,
    actorUserId: fx.ownerUserId,
    env: e,
  });
  await acceptHold({
    sessionId: session.id,
    holdId: "hold-A",
    payer: "tr5PayerAddressOfTheDriver",
    amountUnits: BigInt(10_000),
    expiresAt: new Date(Date.now() + 3_600_000),
    block: BigInt(7_112_884),
    txIndex: 3,
    eventIndex: 1,
    env: e,
  });
  if (simulated) {
    await simMeter({ sessionId: session.id, kwhTotal: 4.25, powerKw: 22, env: e });
  }
  await requestStop({ sessionId: session.id, reason: "button" });
  await settleSession({
    sessionId: session.id,
    capturedUnits: BigInt(4_250),
    refundedUnits: BigInt(5_750),
    closeBlock: BigInt(7_112_999),
    closeTx: "11-0",
    closeReason: "Closed",
  });
  return session;
}

describe("buildPlwtReceipt", () => {
  it("состав чека — кВт·ч и PLWT, без единой денежной строки", async () => {
    const session = await settled();
    const receipt = await readPlwtReceiptByCode(session.code);

    expect(receipt).not.toBeNull();
    expect(receipt).toMatchObject({
      code: session.code,
      pointName: expect.stringContaining(PREFIX),
      connectorType: "TYPE2",
      connectorPowerKw: 22,
      deliveredKwh: "4.250",
      capturedPlwt: "4.250",
      refundedPlwt: "5.750",
      closeBlock: "7112999",
      closeTx: "11-0",
      closeReason: "Closed",
      simulated: true,
    });
    expect(receipt?.startedAt).toBeTruthy();
    expect(receipt?.endedAt).toBeTruthy();

    // §46 для PLWT — без денег вовсе: ни суммы, ни валюты, ни НДС.
    const text = JSON.stringify(receipt).toLowerCase();
    for (const forbidden of ["fiat", "currency", "eur", "vat", "ндс", "price"]) {
      expect(text).not.toContain(forbidden);
    }
  });

  it("адрес водителя сокращён: целиком он в чеке не нужен", async () => {
    const session = await settled();
    const receipt = await readPlwtReceiptByCode(session.code);
    expect(receipt?.payerShort).toBe("tr5Pay…river");
    expect(JSON.stringify(receipt)).not.toContain("tr5PayerAddressOfTheDriver");
  });

  it("имитация говорит о себе", async () => {
    const session = await settled(true);
    expect((await readPlwtReceiptByCode(session.code))?.simulated).toBe(true);
    const real = await settled(false);
    expect((await readPlwtReceiptByCode(real.code))?.simulated).toBe(false);
  });

  it("нерассчитанный сеанс чека не даёт", async () => {
    const session = await createSession({
      pointId: fx.pointId,
      connectorId: fx.connectorId,
      requestedKwh: 10,
      actorUserId: fx.ownerUserId,
      env: env(),
    });
    expect(await readPlwtReceiptByCode(session.code)).toBeNull();
    expect(buildPlwtReceipt({ ...session, status: "ACTIVE" })).toBeNull();
  });

  it("чужого кода не существует", async () => {
    expect(await readPlwtReceiptByCode("нет-такого-кода")).toBeNull();
    expect(await readPlwtReceiptByCode("")).toBeNull();
  });
});
