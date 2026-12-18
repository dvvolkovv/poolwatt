import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";

import { ZoneEngine } from "./engine";
import { mintToken } from "./token-registry";
import { getOrCreateWallet } from "./wallet-service";

const PREFIX = "engine-test-";
const ZONE = "ENGINETEST";

let zoneId = "";
let sellerId = "";
let buyerId = "";
let sellerWalletId = "";
let buyerWalletId = "";
let assetId = "";

async function cleanup() {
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

/** Положить продавцу кВт·ч в кошелёк. */
async function giveKwh(amountKwh: number) {
  await prisma.energyToken.deleteMany({ where: { zoneId } });
  await prisma.wallet.update({
    where: { id: sellerWalletId },
    data: { kwhBalance: 0, heldKwh: 0 },
  });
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
        corridorPct: 50,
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
  await prisma.orderIntake.deleteMany({ where: { zoneId } });
  await prisma.order.deleteMany({ where: { zoneId } });
  await prisma.wallet.update({
    where: { id: buyerWalletId },
    data: { fiatBalance: 100, reservedFiat: 0, kwhBalance: 0, heldKwh: 0 },
  });
  await prisma.wallet.update({
    where: { id: sellerWalletId },
    data: { fiatBalance: 0, reservedFiat: 0, heldKwh: 0 },
  });
  await giveKwh(50);
});

const sell = (amountKwh: number, limitPrice: number | null, type: "LIMIT" | "MARKET" = "LIMIT") => ({
  userId: sellerId,
  walletId: sellerWalletId,
  side: "SELL" as const,
  type,
  amountKwh,
  limitPrice,
  intervalStart: null,
  idempotencyKey: null,
});

const buy = (amountKwh: number, limitPrice: number | null, type: "LIMIT" | "MARKET" = "LIMIT") => ({
  userId: buyerId,
  walletId: buyerWalletId,
  side: "BUY" as const,
  type,
  amountKwh,
  limitPrice,
  intervalStart: null,
  idempotencyKey: null,
});

describe("подъём матчера", () => {
  it("книга поднимается из открытых заявок базы", async () => {
    const wallet = await getOrCreateWallet(sellerId, zoneId);
    await prisma.order.createMany({
      data: [
        {
          walletId: wallet.id,
          zoneId,
          side: "SELL",
          type: "LIMIT",
          amountKwh: 5,
          limitPrice: 0.2,
          status: "NEW",
        },
        {
          walletId: wallet.id,
          zoneId,
          side: "SELL",
          type: "LIMIT",
          amountKwh: 8,
          filledKwh: 3,
          limitPrice: 0.22,
          status: "PARTIALLY_FILLED",
        },
        {
          walletId: wallet.id,
          zoneId,
          side: "SELL",
          type: "LIMIT",
          amountKwh: 4,
          limitPrice: 0.3,
          status: "CANCELLED",
        },
      ],
    });

    const engine = await ZoneEngine.boot(zoneId);
    // Снятая заявка в книгу не поднимается, частично исполненная — остатком.
    expect(engine.book.size).toBe(2);
    expect(engine.book.levels("SELL", 5)).toEqual([
      { price: 0.2, amountKwh: 5, orders: 1 },
      { price: 0.22, amountKwh: 5, orders: 1 },
    ]);
    await engine.close();
  });

  it("номер журнала продолжается с последнего записанного", async () => {
    await prisma.orderIntake.create({
      data: { zoneId, seq: 7, payload: { side: "BUY" } },
    });
    const engine = await ZoneEngine.boot(zoneId);
    const result = await engine.accept(sell(1, 0.3));
    expect(result.seq).toBe(8);
    await engine.close();
  });
});

describe("приём заявки", () => {
  it("лимитная заявка без встречной становится в книгу", async () => {
    const engine = await ZoneEngine.boot(zoneId);
    const result = await engine.accept(sell(5, 0.3));

    expect(result.status).toBe("NEW");
    expect(result.filledKwh).toBe(0);
    expect(engine.book.size).toBe(1);
    expect(result.seq).toBe(1);

    const row = await prisma.orderIntake.findFirstOrThrow({ where: { zoneId, seq: 1 } });
    expect(row.payload).toMatchObject({ side: "SELL", amountKwh: 5 });
    await engine.close();
  });

  it("рыночная заявка исполняется по книге и расчёт получает сделки", async () => {
    const engine = await ZoneEngine.boot(zoneId);
    const resting = await engine.accept(sell(5, 0.2));
    const taker = await engine.accept(buy(3, null, "MARKET"));

    expect(taker.status).toBe("FILLED");
    expect(taker.filledKwh).toBe(3);
    expect(taker.avgPrice).toBe(0.2);
    expect(taker.fills).toEqual([{ makerOrderId: resting.orderId, amountKwh: 3, price: 0.2 }]);

    // Расчёту уходят обе заявки и одна сделка между ними.
    const pending = engine.drain();
    expect(pending.filter((p) => p.kind === "order")).toHaveLength(2);
    expect(pending.filter((p) => p.kind === "fill")).toHaveLength(1);
    expect(engine.drain()).toHaveLength(0);
    await engine.close();
  });

  it("неисполненная рыночная заявка не встаёт в книгу, а истекает", async () => {
    const engine = await ZoneEngine.boot(zoneId);
    const result = await engine.accept(buy(3, null, "MARKET"));
    expect(result.status).toBe("EXPIRED");
    expect(engine.book.size).toBe(0);
    await engine.close();
  });

  it("цена вне коридора §16.5 в книгу не попадает", async () => {
    const engine = await ZoneEngine.boot(zoneId);
    const result = await engine.accept(sell(5, 0.9));
    expect(result.status).toBe("REJECTED");
    expect(result.rejectReason).toMatch(/corridor/i);
    expect(engine.book.size).toBe(0);
    await engine.close();
  });
});

describe("удержания матчера", () => {
  it("продать больше, чем держишь, нельзя", async () => {
    await giveKwh(4);
    const engine = await ZoneEngine.boot(zoneId);
    const result = await engine.accept(sell(5, 0.3));
    expect(result.status).toBe("REJECTED");
    expect(result.rejectReason).toMatch(/kWh/);
    await engine.close();
  });

  // Та самая ошибка, которую в ноябре нашёл нагрузочный тест на старом пути:
  // одни и те же кВт·ч продавались дважды. В памяти её ловит резерв.
  it("одни и те же кВт·ч нельзя продать дважды", async () => {
    await giveKwh(5);
    const engine = await ZoneEngine.boot(zoneId);
    const first = await engine.accept(sell(5, 0.3));
    expect(first.status).toBe("NEW");

    const second = await engine.accept(sell(5, 0.3));
    expect(second.status).toBe("REJECTED");
    expect(engine.book.size).toBe(1);
    await engine.close();
  });

  it("снятая заявка возвращает удержание, и те же кВт·ч можно предложить снова", async () => {
    await giveKwh(5);
    const engine = await ZoneEngine.boot(zoneId);
    const first = await engine.accept(sell(5, 0.3));
    expect(engine.cancel(first.orderId, sellerWalletId)).toBe(true);
    expect(engine.book.size).toBe(0);

    const again = await engine.accept(sell(5, 0.3));
    expect(again.status).toBe("NEW");
    await engine.close();
  });

  it("купить без денег нельзя", async () => {
    await prisma.wallet.update({ where: { id: buyerWalletId }, data: { fiatBalance: 0.5 } });
    const engine = await ZoneEngine.boot(zoneId);
    await engine.accept(sell(5, 0.2));
    const result = await engine.accept(buy(5, 0.2));
    expect(result.status).toBe("REJECTED");
    expect(result.rejectReason).toMatch(/funds/i);
    await engine.close();
  });

  it("покупатель держит деньги под стоящую заявку — в самой базе", async () => {
    const engine = await ZoneEngine.boot(zoneId);
    await engine.accept(buy(100, 0.3));
    // 100 кВт·ч × 0,30 = 30 плюс комиссия; свободно было 100.
    const wallet = await prisma.wallet.findUniqueOrThrow({ where: { id: buyerWalletId } });
    expect(Number(wallet.reservedFiat)).toBeGreaterThanOrEqual(30);
    const second = await engine.accept(buy(300, 0.3));
    expect(second.status).toBe("REJECTED");
    await engine.close();
  });
});

// Аренда удержаний: матчер держит в базе больше, чем обещал, иначе на каждую
// заявку приходился бы свой `UPDATE` (замер 18.12 — 1696 заявок/с вместо
// 8639). Запертым остаться это не может: остаток возвращается раз на пачку.
describe("аренда удержаний", () => {
  it("удержано с запасом, а неиспользованное возвращается", async () => {
    await giveKwh(50);
    const engine = await ZoneEngine.boot(zoneId);
    await engine.accept(sell(1, 0.3));

    const during = await prisma.wallet.findUniqueOrThrow({ where: { id: sellerWalletId } });
    expect(Number(during.heldKwh)).toBeGreaterThan(1);

    engine.drain();
    await engine.releaseLease();

    const after = await prisma.wallet.findUniqueOrThrow({ where: { id: sellerWalletId } });
    expect(Number(after.heldKwh)).toBe(1);
    await engine.close();
  });

  it("второй заявке база уже не нужна: берёт из аренды", async () => {
    await giveKwh(50);
    const engine = await ZoneEngine.boot(zoneId);
    await engine.accept(sell(1, 0.3));
    const held = Number(
      (await prisma.wallet.findUniqueOrThrow({ where: { id: sellerWalletId } })).heldKwh,
    );
    await engine.accept(sell(1, 0.31));
    const same = Number(
      (await prisma.wallet.findUniqueOrThrow({ where: { id: sellerWalletId } })).heldKwh,
    );
    expect(same).toBe(held);
    await engine.close();
  });

  it("закрытие матчера не оставляет запертых кВт·ч", async () => {
    await giveKwh(50);
    const engine = await ZoneEngine.boot(zoneId);
    const order = await engine.accept(sell(1, 0.3));
    expect(engine.cancel(order.orderId, sellerWalletId)).toBe(true);
    await engine.close();

    const after = await prisma.wallet.findUniqueOrThrow({ where: { id: sellerWalletId } });
    expect(Number(after.heldKwh)).toBe(0);
  });
});

describe("повтор по ключу идемпотентности", () => {
  it("тот же ключ отдаёт ту же заявку и второй строки журнала не пишет", async () => {
    const engine = await ZoneEngine.boot(zoneId);
    const first = await engine.accept({ ...sell(5, 0.3), idempotencyKey: "k-1" });
    const again = await engine.accept({ ...sell(5, 0.3), idempotencyKey: "k-1" });

    expect(again.orderId).toBe(first.orderId);
    expect(again.replay).toBe(true);
    expect(await prisma.orderIntake.count({ where: { zoneId } })).toBe(1);
    expect(engine.book.size).toBe(1);
    await engine.close();
  });
});

// Самое важное свойство одного писателя: решения принимаются синхронно. Если
// резерв меняется после ожидания журнала, две одновременные заявки видят один
// и тот же запас — это та самая ошибка, которую нагрузочный тест нашёл в
// ноябре на старом пути, и повторять её в памяти нельзя.
describe("одновременные заявки", () => {
  it("двое разом продают один и тот же запас — проходит один", async () => {
    await giveKwh(5);
    const engine = await ZoneEngine.boot(zoneId);
    // Первый вызов прогревает резерв кошелька, дальше решения синхронные.
    const warm = await engine.accept(sell(1, 0.3));
    expect(warm.status).toBe("NEW");

    const results = await Promise.all([
      engine.accept(sell(4, 0.3)),
      engine.accept(sell(4, 0.3)),
    ]);
    const accepted = results.filter((r) => r.status === "NEW");
    expect(accepted).toHaveLength(1);
    expect(results.filter((r) => r.status === "REJECTED")).toHaveLength(1);
    await engine.close();
  });

  it("сотня одновременных заявок получает сто разных номеров журнала", async () => {
    const engine = await ZoneEngine.boot(zoneId);
    const results = await Promise.all(
      Array.from({ length: 100 }, (_, i) => engine.accept(sell(0.1, 0.2 + i / 10000))),
    );
    const seqs = results.map((r) => r.seq);
    expect(new Set(seqs).size).toBe(100);
    expect(await prisma.orderIntake.count({ where: { zoneId } })).toBe(100);
    await engine.close();
  });
});
