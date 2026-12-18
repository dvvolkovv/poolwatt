import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";

import { ZoneEngine } from "./engine";
import { num } from "./decimal";
import { settleBatch } from "./settlement-batch";
import { mintToken } from "./token-registry";
import { getOrCreateWallet } from "./wallet-service";

const PREFIX = "settle-batch-";
const ZONE = "SETTLEBATCH";

let zoneId = "";
let sellerId = "";
let buyerId = "";
let sellerWalletId = "";
let buyerWalletId = "";
let assetId = "";

async function cleanup() {
  await prisma.receipt.deleteMany({ where: { trade: { zone: { code: ZONE } } } });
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

async function giveKwh(amountKwh: number) {
  await prisma.energyToken.deleteMany({ where: { zoneId } });
  await prisma.wallet.update({ where: { id: sellerWalletId }, data: { kwhBalance: 0 } });
  if (amountKwh <= 0) return;
  await mintToken(prisma, {
    assetId,
    zoneId,
    intervalStart: new Date(Date.UTC(2026, 11, 18, 2, 0, 0)),
    amountKwh,
    ownerWalletId: sellerWalletId,
  });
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
        spotPrice: 0.25,
        corridorPct: 80,
      },
    })
  ).id;
  sellerId = (
    await prisma.user.create({ data: { username: PREFIX + "seller", passwordHash: "x" } })
  ).id;
  buyerId = (
    await prisma.user.create({ data: { username: PREFIX + "buyer", passwordHash: "x" } })
  ).id;
  const company = await prisma.company.create({
    data: {
      legalName: PREFIX + "company",
      country: "SK",
      regNumber: PREFIX + "1",
      type: "PRODUCER",
      kybStatus: "APPROVED",
      ownerUserId: sellerId,
    },
  });
  assetId = (
    await prisma.asset.create({
      data: {
        companyId: company.id,
        kind: "SOLAR",
        name: PREFIX + "panel",
        capacityKw: 10,
        gridZoneId: zoneId,
        status: "ACTIVE",
      },
    })
  ).id;
  sellerWalletId = (await getOrCreateWallet(sellerId, zoneId)).id;
  buyerWalletId = (await getOrCreateWallet(buyerId, zoneId)).id;
});

afterAll(async () => {
  await cleanup();
});

beforeEach(async () => {
  await prisma.receipt.deleteMany({ where: { trade: { zoneId } } });
  await prisma.trade.deleteMany({ where: { zoneId } });
  await prisma.order.deleteMany({ where: { zoneId } });
  await prisma.orderIntake.deleteMany({ where: { zoneId } });
  await prisma.wallet.update({
    where: { id: buyerWalletId },
    data: { fiatBalance: 1000, reservedFiat: 0, kwhBalance: 0, heldKwh: 0 },
  });
  await prisma.wallet.update({
    where: { id: sellerWalletId },
    data: { fiatBalance: 0, reservedFiat: 0, heldKwh: 0 },
  });
  await giveKwh(500);
});

const sell = (amountKwh: number, limitPrice: number) => ({
  userId: sellerId,
  walletId: sellerWalletId,
  side: "SELL" as const,
  type: "LIMIT" as const,
  amountKwh,
  limitPrice,
  intervalStart: null,
  idempotencyKey: null,
});

const buyLimit = (amountKwh: number, limitPrice: number) => ({
  userId: buyerId,
  walletId: buyerWalletId,
  side: "BUY" as const,
  type: "LIMIT" as const,
  amountKwh,
  limitPrice,
  intervalStart: null,
  idempotencyKey: null,
});

const sellMarket = (amountKwh: number) => ({
  userId: sellerId,
  walletId: sellerWalletId,
  side: "SELL" as const,
  type: "MARKET" as const,
  amountKwh,
  limitPrice: null,
  intervalStart: null,
  idempotencyKey: null,
});

const buyMarket = (amountKwh: number) => ({
  userId: buyerId,
  walletId: buyerWalletId,
  side: "BUY" as const,
  type: "MARKET" as const,
  amountKwh,
  limitPrice: null,
  intervalStart: null,
  idempotencyKey: null,
});

describe("расчёт пачками", () => {
  it("кладёт в базу заявки, сделку, чек и двигает деньги с энергией", async () => {
    const engine = await ZoneEngine.boot(zoneId);
    await engine.accept(sell(10, 0.2));
    const taker = await engine.accept(buyMarket(4));
    const result = await settleBatch(engine.drain());
    await engine.close();

    expect(result.orders).toBe(2);
    expect(result.trades).toBe(1);
    expect(result.kwh).toBe(4);

    const trade = await prisma.trade.findFirstOrThrow({ where: { zoneId } });
    expect(num(trade.amountKwh)).toBe(4);
    expect(num(trade.price)).toBe(0.2);

    // §46: у сделки свой чек со своим номером.
    const receipt = await prisma.receipt.findFirstOrThrow({ where: { tradeId: trade.id } });
    expect(receipt.number).toMatch(/^PW-\d{4}-\d{6}$/);

    const buyer = await prisma.wallet.findUniqueOrThrow({ where: { id: buyerWalletId } });
    const seller = await prisma.wallet.findUniqueOrThrow({ where: { id: sellerWalletId } });
    // 4 кВт·ч × 0,20 = 0,80 плюс комиссия покупателя 0,01.
    expect(num(buyer.fiatBalance)).toBe(999.19);
    expect(num(buyer.kwhBalance)).toBe(4);
    expect(num(seller.fiatBalance)).toBe(0.79);

    // Заявка покупателя исполнена, заявка продавца — частично.
    const takerRow = await prisma.order.findUniqueOrThrow({ where: { id: taker.orderId } });
    expect(takerRow.status).toBe("FILLED");
    const makerRow = await prisma.order.findFirstOrThrow({ where: { zoneId, side: "SELL" } });
    expect(makerRow.status).toBe("PARTIALLY_FILLED");
    expect(num(makerRow.filledKwh)).toBe(4);

    // Журнал приёма закрыт обеими заявками.
    expect(await prisma.orderIntake.count({ where: { zoneId, settledAt: null } })).toBe(0);
  });

  it("партии несут номер своей сделки — по ним прослеживается выручка (§30)", async () => {
    const engine = await ZoneEngine.boot(zoneId);
    await engine.accept(sell(10, 0.2));
    await engine.accept(buyMarket(4));
    await settleBatch(engine.drain());
    await engine.close();

    const trade = await prisma.trade.findFirstOrThrow({ where: { zoneId } });
    const sold = await prisma.energyToken.findMany({ where: { soldTradeId: trade.id } });
    expect(sold.length).toBeGreaterThan(0);
    expect(sold.every((token) => token.assetId === assetId)).toBe(true);
  });

  it("повторный заход той же пачки ничего не удваивает", async () => {
    const engine = await ZoneEngine.boot(zoneId);
    await engine.accept(sell(10, 0.2));
    await engine.accept(buyMarket(4));
    const batch = engine.drain();
    await engine.close();

    await settleBatch(batch);
    const again = await settleBatch(batch);

    expect(again.trades).toBe(0);
    expect(again.skipped).toBeGreaterThan(0);
    expect(await prisma.trade.count({ where: { zoneId } })).toBe(1);
    const buyer = await prisma.wallet.findUniqueOrThrow({ where: { id: buyerWalletId } });
    expect(num(buyer.fiatBalance)).toBe(999.19);
  });

  it("полностью исполненный мейкер закрывается статусом FILLED", async () => {
    const engine = await ZoneEngine.boot(zoneId);
    const maker = await engine.accept(sell(4, 0.2));
    await engine.accept(buyMarket(4));
    await settleBatch(engine.drain());
    await engine.close();

    const row = await prisma.order.findUniqueOrThrow({ where: { id: maker.orderId } });
    expect(row.status).toBe("FILLED");
    expect(num(row.filledKwh)).toBe(4);
  });

  it("стоящая заявка покупателя платит из своего удержания", async () => {
    const engine = await ZoneEngine.boot(zoneId);
    // Покупатель стоит в книге, продавец приходит рыночной заявкой.
    const bid = await engine.accept({
      userId: buyerId,
      walletId: buyerWalletId,
      side: "BUY",
      type: "LIMIT",
      amountKwh: 10,
      limitPrice: 0.25,
      intervalStart: null,
      idempotencyKey: null,
    });
    await settleBatch(engine.drain());

    const held = await prisma.wallet.findUniqueOrThrow({ where: { id: buyerWalletId } });
    expect(num(held.reservedFiat)).toBeGreaterThan(0);

    await engine.accept({
      userId: sellerId,
      walletId: sellerWalletId,
      side: "SELL",
      type: "MARKET",
      amountKwh: 10,
      limitPrice: null,
      intervalStart: null,
      idempotencyKey: null,
    });
    await settleBatch(engine.drain());
    await engine.close();

    const after = await prisma.wallet.findUniqueOrThrow({ where: { id: buyerWalletId } });
    // Удержание израсходовано сделкой, а не осталось висеть вторым списанием.
    expect(num(after.reservedFiat)).toBe(0);
    expect(num(after.kwhBalance)).toBe(10);
    const bidRow = await prisma.order.findUniqueOrThrow({ where: { id: bid.orderId } });
    expect(bidRow.status).toBe("FILLED");
  });

  // §17: расчёт идёт пачками и может отставать от приёма, но считанными
  // сделками в секунду обойтись тоже нельзя. Порог низкий нарочно: он ловит
  // возврат к «обращению на сделку», а не меряет железо.
  it("держит больше 150 сделок в секунду пачкой", async () => {
    const engine = await ZoneEngine.boot(zoneId);
    for (let i = 0; i < 100; i += 1) {
      await engine.accept(sell(1, 0.2 + i / 10000));
    }
    await settleBatch(engine.drain());

    for (let i = 0; i < 100; i += 1) {
      await engine.accept(buyMarket(1));
    }
    const batch = engine.drain();
    const started = process.hrtime.bigint();
    const result = await settleBatch(batch);
    const seconds = Number(process.hrtime.bigint() - started) / 1e9;
    await engine.close();

    expect(result.trades).toBe(100);
    expect(result.trades / seconds).toBeGreaterThan(150);
  });
});

// §17: удержание не может пережить свои кВт·ч и не может исчезнуть раньше них.
// Проверяется не «расчёт прошёл», а то, что после него в кошельке стоит ровно
// столько, сколько обещано книге, — ни больше, ни меньше.
describe("расчёт снимает удержания", () => {
  it("исполненное освобождается, остаток заявки — держится", async () => {
    const engine = await ZoneEngine.boot(zoneId);
    await engine.accept(sell(10, 0.2));

    // Удержано не меньше обещанного: матчер берёт аренду с запасом и вернёт
    // неиспользованное той же пачкой.
    const held = await prisma.wallet.findUniqueOrThrow({ where: { id: sellerWalletId } });
    expect(num(held.heldKwh)).toBeGreaterThanOrEqual(10);

    await engine.accept(buyMarket(4));
    await settleBatch(engine.drain());
    await engine.close();

    const seller = await prisma.wallet.findUniqueOrThrow({ where: { id: sellerWalletId } });
    expect(num(seller.kwhBalance)).toBe(496);
    // Под стоящим остатком заявки — 6 кВт·ч, остальное свободно.
    expect(num(seller.heldKwh)).toBe(6);
  });

  it("рыночная продажа без встречной ничего не держит", async () => {
    const engine = await ZoneEngine.boot(zoneId);
    const result = await engine.accept(sellMarket(7));
    expect(result.status).toBe("EXPIRED");
    await settleBatch(engine.drain());
    await engine.close();

    const seller = await prisma.wallet.findUniqueOrThrow({ where: { id: sellerWalletId } });
    expect(num(seller.heldKwh)).toBe(0);
    expect(num(seller.kwhBalance)).toBe(500);
  });

  it("покупатель держит ровно столько, сколько стоит его остаток", async () => {
    const engine = await ZoneEngine.boot(zoneId);
    await engine.accept(sell(4, 0.2));
    await engine.accept(buyLimit(10, 0.25));
    await settleBatch(engine.drain());
    await engine.close();

    const buyer = await prisma.wallet.findUniqueOrThrow({ where: { id: buyerWalletId } });
    // Исполнено 4 кВт·ч по 0,20 (0,80 + 0,01 комиссии), осталось стоять
    // 6 кВт·ч по 0,25 — это 1,50 плюс комиссия 0,02.
    expect(num(buyer.kwhBalance)).toBe(4);
    expect(num(buyer.fiatBalance)).toBe(999.19);
    expect(num(buyer.reservedFiat)).toBe(1.52);
    const row = await prisma.order.findFirstOrThrow({ where: { zoneId, side: "BUY" } });
    expect(num(row.reservedFiat)).toBe(1.52);
  });

  it("после полного круга свободное снова можно потратить", async () => {
    const engine = await ZoneEngine.boot(zoneId);
    await engine.accept(sell(500, 0.2));
    await engine.accept(buyMarket(500));
    await settleBatch(engine.drain());
    await engine.close();

    const seller = await prisma.wallet.findUniqueOrThrow({ where: { id: sellerWalletId } });
    expect(num(seller.kwhBalance)).toBe(0);
    expect(num(seller.heldKwh)).toBe(0);
    const buyer = await prisma.wallet.findUniqueOrThrow({ where: { id: buyerWalletId } });
    expect(num(buyer.reservedFiat)).toBe(0);
    expect(num(buyer.kwhBalance)).toBe(500);
  });
});
