// §17: одни и те же кВт·ч не уходят дважды разными путями.
//
// Самое главное свойство удержаний, и проверять его надо не на единицах, а
// сквозь весь путь: продавец выставил лот в книгу матчера, а потом поехал
// заряжаться теми же кВт·ч. До удержаний проходили оба — биржа обещала
// покупателю энергию, которую водитель уже сжёг, и расчёт падал после того,
// как покупателю сказали «исполнено».

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";

import { ZoneEngine } from "./engine";
import { chargeSession, quoteCharge } from "./payment-service";
import { settleBatch } from "./settlement-batch";
import { mintToken } from "./token-registry";
import { getOrCreateWallet } from "./wallet-service";

const PREFIX = "holds-flow-";
const ZONE = "HOLDSFLOW";

let zoneId = "";
let userId = "";
let walletId = "";
let assetId = "";

async function cleanup() {
  await prisma.receipt.deleteMany({ where: { payment: { zone: { code: ZONE } } } });
  await prisma.payment.deleteMany({ where: { zone: { code: ZONE } } });
  await prisma.chargeSession.deleteMany({ where: { zone: { code: ZONE } } });
  await prisma.orderIntake.deleteMany({ where: { zone: { code: ZONE } } });
  await prisma.trade.deleteMany({ where: { zone: { code: ZONE } } });
  await prisma.order.deleteMany({ where: { zone: { code: ZONE } } });
  await prisma.energyToken.deleteMany({ where: { zone: { code: ZONE } } });
  await prisma.wallet.deleteMany({ where: { zone: { code: ZONE } } });
  await prisma.asset.deleteMany({ where: { gridZone: { code: ZONE } } });
  await prisma.company.deleteMany({ where: { legalName: { startsWith: PREFIX } } });
  await prisma.gridZone.deleteMany({ where: { code: ZONE } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

beforeAll(async () => {
  await cleanup();
  zoneId = (
    await prisma.gridZone.create({
      data: {
        code: ZONE,
        country: "SK",
        name: PREFIX + "zone",
        currency: "EUR",
        intervalMinutes: 60,
        spotPrice: 0.2,
        corridorPct: 50,
      },
    })
  ).id;
  userId = (await prisma.user.create({ data: { username: PREFIX + "u", passwordHash: "x" } })).id;
  const company = await prisma.company.create({
    data: {
      legalName: PREFIX + "company",
      country: "SK",
      regNumber: PREFIX + "1",
      type: "PRODUCER",
      kybStatus: "APPROVED",
      ownerUserId: userId,
    },
  });
  assetId = (
    await prisma.asset.create({
      data: {
        companyId: company.id,
        gridZoneId: zoneId,
        kind: "SOLAR",
        name: PREFIX + "asset",
        capacityKw: 10,
        status: "ACTIVE",
      },
    })
  ).id;
  walletId = (await getOrCreateWallet(userId, zoneId)).id;
});

afterAll(cleanup);

beforeEach(async () => {
  await prisma.orderIntake.deleteMany({ where: { zoneId } });
  await prisma.order.deleteMany({ where: { zoneId } });
  await prisma.payment.deleteMany({ where: { zoneId } });
  await prisma.energyToken.deleteMany({ where: { zoneId } });
  await prisma.wallet.update({
    where: { id: walletId },
    data: { kwhBalance: 0, heldKwh: 0, fiatBalance: 0, reservedFiat: 0 },
  });
  await mintToken(prisma, {
    assetId,
    zoneId,
    intervalStart: new Date(Date.UTC(2026, 11, 18, 4, 0, 0)),
    amountKwh: 10,
    ownerWalletId: walletId,
  });
});

const sell = (amountKwh: number) => ({
  userId,
  walletId,
  side: "SELL" as const,
  type: "LIMIT" as const,
  amountKwh,
  limitPrice: 0.2,
  intervalStart: null,
  idempotencyKey: null,
});

describe("лот в книге и зарядка спорят за одни кВт·ч", () => {
  it("выставленное на бирже не сжигается зарядкой", async () => {
    const engine = await ZoneEngine.boot(zoneId);
    const order = await engine.accept(sell(10));
    expect(order.status).toBe("NEW");
    await settleBatch(engine.drain());
    await engine.close();

    // Денег у водителя нет, купить недостающее не на что: весь расчёт
    // держится на его собственных кВт·ч, а они обещаны книге.
    const plan = await quoteCharge({ userId, zoneId, requestedKwh: 10 });
    expect(plan.kwhFromBalance).toBe(0);

    const session = await chargeSession({ userId, zoneId, requestedKwh: 10 });
    expect(session.kwhFromBalance).toBe(0);
    expect(session.unservedKwh).toBe(10);

    const wallet = await prisma.wallet.findUniqueOrThrow({ where: { id: walletId } });
    expect(Number(wallet.kwhBalance)).toBe(10);
    expect(Number(wallet.heldKwh)).toBe(10);
  });

  it("сожжённое зарядкой не выставляется на биржу", async () => {
    const session = await chargeSession({ userId, zoneId, requestedKwh: 6 });
    expect(session.kwhFromBalance).toBe(6);

    const engine = await ZoneEngine.boot(zoneId);
    const order = await engine.accept(sell(10));
    expect(order.status).toBe("REJECTED");
    expect(order.rejectReason).toMatch(/4 kWh free/);

    const ok = await engine.accept(sell(4));
    expect(ok.status).toBe("NEW");
    await engine.close();
  });

  it("часть обещана бирже — заряжается остаток, и баланс сходится", async () => {
    const engine = await ZoneEngine.boot(zoneId);
    await engine.accept(sell(7));
    await settleBatch(engine.drain());
    await engine.close();

    // Просит ровно свободное: деньги на покупку недостающего ему не нужны.
    const session = await chargeSession({ userId, zoneId, requestedKwh: 3 });
    expect(session.kwhFromBalance).toBe(3);
    expect(session.unservedKwh).toBe(0);

    const wallet = await prisma.wallet.findUniqueOrThrow({ where: { id: walletId } });
    expect(Number(wallet.kwhBalance)).toBe(7);
    expect(Number(wallet.heldKwh)).toBe(7);
    // Свободного не осталось: всё, что есть, обещано книге.
    const more = await chargeSession({ userId, zoneId, requestedKwh: 1 });
    expect(more.kwhFromBalance).toBe(0);
  });

  it("подъём матчера отклоняет заявку, под которой кВт·ч уже нет", async () => {
    const engine = await ZoneEngine.boot(zoneId);
    const order = await engine.accept(sell(10));
    await settleBatch(engine.drain());
    await engine.close();

    // Удержание снято «чужими руками» — так выглядит сбой между удержанием и
    // журналом, и так же выглядела бы книга, унаследованная от старого пути,
    // который удержаний не ставил вовсе.
    await prisma.wallet.update({ where: { id: walletId }, data: { heldKwh: 0 } });
    await prisma.energyToken.deleteMany({ where: { zoneId } });
    await prisma.wallet.update({ where: { id: walletId }, data: { kwhBalance: 0 } });

    const again = await ZoneEngine.boot(zoneId);
    expect(again.book.size).toBe(0);
    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.orderId } });
    expect(row.status).toBe("REJECTED");
    expect(row.rejectReason).toMatch(/no longer holds/);
    await again.close();
  });
});
