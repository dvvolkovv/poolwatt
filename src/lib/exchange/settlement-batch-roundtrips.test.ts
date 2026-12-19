// §17: расчёт пачками не ходит в базу «по кошельку».
//
// Прежний расчёт делал 8 постоянных обращений плюс по три на каждый
// задействованный кошелёк: чтение партий продавца, правка баланса кВт·ч,
// правка денег с удержаниями. На четырёхстах продавцах это 1208 кругов до
// Postgres, и в них уходило почти всё время расчёта (268 сделок/с при 10 415
// принятых заявках в секунду).
//
// Сторож меряет не миллисекунды, а именно это: пачка с восемью продавцами
// обязана стоить столько же обращений, сколько пачка с двумя. Число
// миллисекунд зависело бы от железа, число обращений — только от кода.
//
// Считает обращения обёртка над клиентом Prisma: счётчик стоит на делегатах
// моделей и на сыром SQL, и клиент транзакции оборачивается тем же способом —
// иначе всё, что расчёт делает внутри транзакции, прошло бы мимо счёта.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ n: 0 }));

vi.mock("@/lib/prisma", async () => {
  const actual = await vi.importActual<typeof import("@/lib/prisma")>("@/lib/prisma");

  const wrapDelegate = (delegate: object) =>
    new Proxy(delegate, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target);
        if (typeof value !== "function") return value;
        return (...args: unknown[]) => {
          calls.n += 1;
          return (value as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    });

  const wrapClient = (client: object): object =>
    new Proxy(client, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target);
        if (prop === "$transaction") {
          return (arg: unknown, options?: unknown) => {
            const run = target as unknown as {
              $transaction: (a: unknown, o?: unknown) => unknown;
            };
            if (typeof arg !== "function") return run.$transaction(arg, options);
            const fn = arg as (tx: object) => unknown;
            return run.$transaction((tx: object) => fn(wrapClient(tx)), options);
          };
        }
        if (typeof prop === "string" && /^\$(queryRaw|executeRaw)/.test(prop)) {
          return (...args: unknown[]) => {
            calls.n += 1;
            return (value as (...a: unknown[]) => unknown).apply(target, args);
          };
        }
        if (typeof value === "function") return (value as () => unknown).bind(target);
        if (
          value !== null &&
          typeof value === "object" &&
          typeof prop === "string" &&
          !prop.startsWith("$") &&
          !prop.startsWith("_")
        ) {
          return wrapDelegate(value as object);
        }
        return value;
      },
    });

  return { ...actual, prisma: wrapClient(actual.prisma as unknown as object) };
});

import { prisma } from "@/lib/prisma";

import { ZoneEngine } from "./engine";
import { num } from "./decimal";
import { settleBatch } from "./settlement-batch";
import { mintToken } from "./token-registry";
import { getOrCreateWallet } from "./wallet-service";

const PREFIX = "settle-rt-";
const ZONE = "SETTLERT";
const INTERVAL = new Date(Date.UTC(2026, 11, 19, 2, 0, 0));

interface Seller {
  userId: string;
  walletId: string;
  assetId: string;
}

let zoneId = "";
let buyerId = "";
let buyerWalletId = "";
let sellers: Seller[] = [];

/** Продавцов берём с запасом: случаю нужно и двое, и восемь. */
const SELLER_COUNT = 8;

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
        corridorPct: 90,
      },
    })
  ).id;

  buyerId = (await prisma.user.create({ data: { username: PREFIX + "buyer", passwordHash: "x" } }))
    .id;
  buyerWalletId = (await getOrCreateWallet(buyerId, zoneId)).id;

  sellers = [];
  for (let i = 0; i < SELLER_COUNT; i += 1) {
    const user = await prisma.user.create({
      data: { username: `${PREFIX}seller_${i}`, passwordHash: "x" },
    });
    const company = await prisma.company.create({
      data: {
        legalName: `${PREFIX}company_${i}`,
        country: "SK",
        regNumber: `${PREFIX}${i}`,
        type: "PRODUCER",
        kybStatus: "APPROVED",
        ownerUserId: user.id,
      },
    });
    // Свой объект у каждого продавца: по нему §30 проследит, чья это энергия.
    const asset = await prisma.asset.create({
      data: {
        companyId: company.id,
        kind: "SOLAR",
        name: `${PREFIX}panel_${i}`,
        capacityKw: 10,
        gridZoneId: zoneId,
        status: "ACTIVE",
      },
    });
    const wallet = await getOrCreateWallet(user.id, zoneId);
    sellers.push({ userId: user.id, walletId: wallet.id, assetId: asset.id });
  }
});

afterAll(async () => {
  await cleanup();
});

beforeEach(async () => {
  await prisma.receipt.deleteMany({ where: { trade: { zoneId } } });
  await prisma.trade.deleteMany({ where: { zoneId } });
  await prisma.order.deleteMany({ where: { zoneId } });
  await prisma.orderIntake.deleteMany({ where: { zoneId } });
  await prisma.energyToken.deleteMany({ where: { zoneId } });
  await prisma.wallet.update({
    where: { id: buyerWalletId },
    data: { fiatBalance: 10_000, reservedFiat: 0, kwhBalance: 0, heldKwh: 0 },
  });
  for (const seller of sellers) {
    await prisma.wallet.update({
      where: { id: seller.walletId },
      data: { fiatBalance: 0, reservedFiat: 0, kwhBalance: 0, heldKwh: 0 },
    });
    // Две партии: старшая по интервалу уходит первой — так видно, что FIFO
    // внутри кошелька жив и после слияния чтения в один запрос.
    await mintToken(prisma, {
      assetId: seller.assetId,
      zoneId,
      intervalStart: INTERVAL,
      amountKwh: 3,
      ownerWalletId: seller.walletId,
    });
    await mintToken(prisma, {
      assetId: seller.assetId,
      zoneId,
      intervalStart: new Date(INTERVAL.getTime() + 3_600_000),
      amountKwh: 7,
      ownerWalletId: seller.walletId,
    });
  }
});

/**
 * Собрать книгу из `count` продавцов и смести её одной рыночной покупкой.
 * Возвращает число обращений к базе, которое стоил сам расчёт.
 */
async function settleWithSellers(count: number): Promise<{ queries: number; trades: number }> {
  const engine = await ZoneEngine.boot(zoneId);
  for (let i = 0; i < count; i += 1) {
    await engine.accept({
      userId: sellers[i].userId,
      walletId: sellers[i].walletId,
      side: "SELL",
      type: "LIMIT",
      amountKwh: 1,
      limitPrice: Number((0.2 + i / 10_000).toFixed(4)),
      intervalStart: null,
      idempotencyKey: null,
    });
  }
  await engine.accept({
    userId: buyerId,
    walletId: buyerWalletId,
    side: "BUY",
    type: "MARKET",
    amountKwh: count,
    limitPrice: null,
    intervalStart: null,
    idempotencyKey: null,
  });

  const batch = engine.drain();
  calls.n = 0;
  const result = await settleBatch(batch);
  const queries = calls.n;
  await engine.close();
  return { queries, trades: result.trades };
}

describe("§17: расчёт пачками не ходит в базу по кошельку", () => {
  it("восемь продавцов стоят столько же обращений, сколько двое", async () => {
    const few = await settleWithSellers(2);
    expect(few.trades).toBe(2);

    await beforeEachReset();

    const many = await settleWithSellers(8);
    expect(many.trades).toBe(8);

    expect(many.queries).toBe(few.queries);
  });
});

describe("расчёт пачкой на нескольких продавцах", () => {
  it("каждому своё: кВт·ч покупателю, деньги продавцам, партии своим сделкам", async () => {
    const engine = await ZoneEngine.boot(zoneId);
    for (let i = 0; i < 4; i += 1) {
      await engine.accept({
        userId: sellers[i].userId,
        walletId: sellers[i].walletId,
        side: "SELL",
        type: "LIMIT",
        amountKwh: 5,
        limitPrice: Number((0.2 + i / 10_000).toFixed(4)),
        intervalStart: null,
        idempotencyKey: null,
      });
    }
    await engine.accept({
      userId: buyerId,
      walletId: buyerWalletId,
      side: "BUY",
      type: "MARKET",
      amountKwh: 20,
      limitPrice: null,
      intervalStart: null,
      idempotencyKey: null,
    });
    const result = await settleBatch(engine.drain());
    await engine.close();

    expect(result.trades).toBe(4);
    expect(result.kwh).toBe(20);

    const buyer = await prisma.wallet.findUniqueOrThrow({ where: { id: buyerWalletId } });
    expect(num(buyer.kwhBalance)).toBe(20);
    expect(num(buyer.heldKwh)).toBe(0);

    for (let i = 0; i < 4; i += 1) {
      const wallet = await prisma.wallet.findUniqueOrThrow({ where: { id: sellers[i].walletId } });
      // Продано 5 из 10 кВт·ч, и удержания под заявкой больше нет.
      expect(num(wallet.kwhBalance)).toBe(5);
      expect(num(wallet.heldKwh)).toBe(0);
      // Выручка 5 × цена минус комиссия — каждому своя, по его цене.
      expect(num(wallet.fiatBalance)).toBeGreaterThan(0.9);
    }
    // Ни один кошелёк пачки не ушёл в минус.
    const all = await prisma.wallet.findMany({ where: { zoneId } });
    expect(all.every((w) => num(w.kwhBalance) >= 0 && num(w.fiatBalance) >= 0)).toBe(true);

    // §30: у каждой партии покупателя — номер своей сделки и объект своего
    // продавца. Слияние чтения партий в один запрос это не размывает.
    const trades = await prisma.trade.findMany({ where: { zoneId } });
    const bought = await prisma.energyToken.findMany({
      where: { ownerWalletId: buyerWalletId },
    });
    expect(bought.length).toBeGreaterThanOrEqual(4);
    const assetsOfSellers = new Set(sellers.slice(0, 4).map((s) => s.assetId));
    for (const token of bought) {
      expect(token.soldTradeId).not.toBeNull();
      expect(trades.some((t) => t.id === token.soldTradeId)).toBe(true);
      expect(assetsOfSellers.has(token.assetId)).toBe(true);
    }
    // FIFO внутри кошелька: первой ушла партия старшего интервала.
    expect(bought.filter((t) => t.intervalStart.getTime() === INTERVAL.getTime()).length).toBe(4);
  });
});

/** Тот же сброс, что в `beforeEach` — случаю нужны две пачки подряд. */
async function beforeEachReset() {
  await prisma.receipt.deleteMany({ where: { trade: { zoneId } } });
  await prisma.trade.deleteMany({ where: { zoneId } });
  await prisma.order.deleteMany({ where: { zoneId } });
  await prisma.orderIntake.deleteMany({ where: { zoneId } });
  await prisma.energyToken.deleteMany({ where: { zoneId } });
  await prisma.wallet.update({
    where: { id: buyerWalletId },
    data: { fiatBalance: 10_000, reservedFiat: 0, kwhBalance: 0, heldKwh: 0 },
  });
  for (const seller of sellers) {
    await prisma.wallet.update({
      where: { id: seller.walletId },
      data: { fiatBalance: 0, reservedFiat: 0, kwhBalance: 0, heldKwh: 0 },
    });
    await mintToken(prisma, {
      assetId: seller.assetId,
      zoneId,
      intervalStart: INTERVAL,
      amountKwh: 3,
      ownerWalletId: seller.walletId,
    });
    await mintToken(prisma, {
      assetId: seller.assetId,
      zoneId,
      intervalStart: new Date(INTERVAL.getTime() + 3_600_000),
      amountKwh: 7,
      ownerWalletId: seller.walletId,
    });
  }
}
