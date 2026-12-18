import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { num } from "@/lib/exchange/decimal";
import { mintToken, routeTokens } from "@/lib/exchange/token-registry";
import { getOrCreateWallet } from "@/lib/exchange/wallet-service";
import { prisma } from "@/lib/prisma";

import {
  LotError,
  buyLot,
  cancelLot,
  closeLots,
  createLot,
  deliverLots,
  freeCapacityKwh,
  readMyLots,
  readOpenLots,
  readSellerZones,
  sellerReliability,
  usableStorageKwh,
} from "./lot-service";

const PREFIX = "lot-test-";
const ZONE = "LOTTEST";

/** Окно начинается через сутки: лот — обещание на будущее. */
const NOW = new Date(Date.UTC(2026, 11, 18, 12, 0, 0));
const WINDOW_START = new Date(Date.UTC(2026, 11, 19, 18, 0, 0));
const WINDOW_END = new Date(Date.UTC(2026, 11, 19, 21, 0, 0));

let zoneId = "";
let sellerId = "";
let buyerId = "";
let assetId = "";
let sellerWalletId = "";
let buyerWalletId = "";

async function cleanup() {
  await prisma.storageLotDelivery.deleteMany({
    where: { lot: { zone: { code: ZONE } } },
  });
  await prisma.storageLot.deleteMany({ where: { zone: { code: ZONE } } });
  await prisma.energyToken.deleteMany({ where: { zone: { code: ZONE } } });
  await prisma.order.deleteMany({ where: { zone: { code: ZONE } } });
  await prisma.wallet.deleteMany({ where: { zone: { code: ZONE } } });
  await prisma.auditLog.deleteMany({ where: { entity: "StorageLot" } });
  await prisma.asset.deleteMany({ where: { gridZone: { code: ZONE } } });
  await prisma.company.deleteMany({ where: { legalName: { startsWith: PREFIX } } });
  await prisma.gridZone.deleteMany({ where: { code: ZONE } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

/** Положить в хранилище столько кВт·ч, сколько просят. */
async function fillStorage(storedKwh: number) {
  await prisma.energyToken.deleteMany({ where: { zoneId } });
  await prisma.asset.update({ where: { id: assetId }, data: { storedKwh: 0 } });
  await prisma.wallet.update({ where: { id: sellerWalletId }, data: { kwhBalance: 0 } });
  if (storedKwh <= 0) return;

  const token = await mintToken(prisma, {
    assetId,
    zoneId,
    intervalStart: new Date(Date.UTC(2026, 11, 18, 2, 0, 0)),
    amountKwh: storedKwh,
    ownerWalletId: sellerWalletId,
  });
  await prisma.$transaction((tx) =>
    routeTokens(tx, {
      tokenId: token.id,
      amountKwh: storedKwh,
      target: { kind: "storage", assetId },
    }),
  );
}

async function openLot(offeredKwh = 9, pricePerKwh = 0.3) {
  return createLot(sellerId, {
    zoneId,
    windowStart: WINDOW_START,
    windowEnd: WINDOW_END,
    offeredKwh,
    pricePerKwh,
    now: NOW,
  });
}

beforeAll(async () => {
  await cleanup();
  const zone = await prisma.gridZone.create({
    data: {
      code: ZONE,
      country: "SK",
      name: PREFIX + "zone",
      currency: "EUR",
      intervalMinutes: 60,
      spotPrice: 0.25,
      corridorPct: 90,
    },
  });
  zoneId = zone.id;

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
      type: "HOUSEHOLD",
      kybStatus: "APPROVED",
      ownerUserId: sellerId,
    },
  });
  // Батарея на 20 кВт·ч, резерв 20%, мощность 5 кВт: за час из неё выходит
  // не больше 5 кВт·ч, сколько бы ни обещал лот.
  assetId = (
    await prisma.asset.create({
      data: {
        companyId: company.id,
        kind: "STORAGE",
        name: PREFIX + "bank",
        capacityKw: 5,
        storageKwh: 20,
        storedKwh: 0,
        reserveSocPct: 20,
        maxSocPct: 100,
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
  await prisma.storageLotDelivery.deleteMany({ where: { lot: { zoneId } } });
  await prisma.storageLot.deleteMany({ where: { zoneId } });
  await prisma.wallet.update({
    where: { id: buyerWalletId },
    data: { fiatBalance: 100, reservedFiat: 0, kwhBalance: 0 },
  });
  await prisma.wallet.update({
    where: { id: sellerWalletId },
    data: { fiatBalance: 0, reservedFiat: 0, kwhBalance: 0 },
  });
  await fillStorage(16);
});

describe("сколько можно обещать", () => {
  it("полезная ёмкость — это ёмкость за вычетом резерва, а не весь корпус", async () => {
    // 20 кВт·ч, резерв 20%, потолок 100% ⇒ 16 кВт·ч.
    expect(await usableStorageKwh(sellerId, zoneId)).toBe(16);
  });

  it("черновик и чужая зона в ёмкость не идут", async () => {
    const other = await prisma.asset.create({
      data: {
        companyId: (await prisma.company.findFirstOrThrow({
          where: { ownerUserId: sellerId },
        })).id,
        kind: "STORAGE",
        name: PREFIX + "draft",
        capacityKw: 5,
        storageKwh: 50,
        reserveSocPct: 0,
        gridZoneId: zoneId,
        status: "DRAFT",
      },
    });
    expect(await usableStorageKwh(sellerId, zoneId)).toBe(16);
    await prisma.asset.delete({ where: { id: other.id } });
  });

  it("обещанное другим лотом уменьшает свободную ёмкость того же окна", async () => {
    expect(await freeCapacityKwh(sellerId, zoneId, WINDOW_START, WINDOW_END)).toBe(16);
    await openLot(9);
    expect(await freeCapacityKwh(sellerId, zoneId, WINDOW_START, WINDOW_END)).toBe(7);
  });

  it("лот с непересекающимся окном свободную ёмкость не трогает", async () => {
    await openLot(9);
    const laterStart = new Date(Date.UTC(2026, 11, 20, 18, 0, 0));
    const laterEnd = new Date(Date.UTC(2026, 11, 20, 21, 0, 0));
    expect(await freeCapacityKwh(sellerId, zoneId, laterStart, laterEnd)).toBe(16);
  });

  it("отменённый лот место больше не держит", async () => {
    const lot = await openLot(9);
    await cancelLot(sellerId, lot.id);
    expect(await freeCapacityKwh(sellerId, zoneId, WINDOW_START, WINDOW_END)).toBe(16);
  });
});

describe("где продавцу есть чем торговать", () => {
  it("зона с действующим хранилищем видна с её полезной ёмкостью", async () => {
    const zones = await readSellerZones(sellerId);
    expect(zones).toHaveLength(1);
    expect(zones[0]).toMatchObject({ zoneId, usableKwh: 16, currency: "EUR" });
  });

  it("у кого хранилищ нет, тому и зон не предлагается", async () => {
    expect(await readSellerZones(buyerId)).toHaveLength(0);
  });
});

describe("создание лота", () => {
  it("обещать больше полезной ёмкости нельзя", async () => {
    await expect(openLot(17)).rejects.toBeInstanceOf(LotError);
  });

  it("окно в прошлом не принимается", async () => {
    await expect(
      createLot(sellerId, {
        zoneId,
        windowStart: new Date(Date.UTC(2026, 11, 17, 18, 0, 0)),
        windowEnd: new Date(Date.UTC(2026, 11, 17, 21, 0, 0)),
        offeredKwh: 3,
        pricePerKwh: 0.3,
        now: NOW,
      }),
    ).rejects.toBeInstanceOf(LotError);
  });

  it("окно должно быть кратно интервалу зоны и не длиннее суток", async () => {
    await expect(
      createLot(sellerId, {
        zoneId,
        windowStart: WINDOW_START,
        windowEnd: new Date(Date.UTC(2026, 11, 19, 18, 30, 0)),
        offeredKwh: 3,
        pricePerKwh: 0.3,
        now: NOW,
      }),
    ).rejects.toBeInstanceOf(LotError);

    await expect(
      createLot(sellerId, {
        zoneId,
        windowStart: WINDOW_START,
        windowEnd: new Date(Date.UTC(2026, 11, 21, 18, 0, 0)),
        offeredKwh: 3,
        pricePerKwh: 0.3,
        now: NOW,
      }),
    ).rejects.toBeInstanceOf(LotError);
  });

  it("объём и цена должны быть положительными", async () => {
    await expect(openLot(0)).rejects.toBeInstanceOf(LotError);
    await expect(openLot(3, 0)).rejects.toBeInstanceOf(LotError);
  });

  it("у кого нет хранилищ, тому и обещать нечем", async () => {
    await expect(
      createLot(buyerId, {
        zoneId,
        windowStart: WINDOW_START,
        windowEnd: WINDOW_END,
        offeredKwh: 1,
        pricePerKwh: 0.3,
        now: NOW,
      }),
    ).rejects.toBeInstanceOf(LotError);
  });

  it("готовый лот виден на доске и у продавца", async () => {
    const lot = await openLot(9);
    const board = await readOpenLots({ zoneId });
    expect(board.map((row) => row.id)).toContain(lot.id);

    const mine = await readMyLots(sellerId);
    expect(mine.selling.map((row) => row.id)).toContain(lot.id);
    expect(mine.buying).toHaveLength(0);
  });
});

describe("покупка лота", () => {
  it("резервирует деньги покупателя и закрывает лот от других", async () => {
    const lot = await openLot(9, 0.3);
    const bought = await buyLot(buyerId, lot.id, {
      purpose: "вечерний пик",
      idempotencyKey: "k-1",
    });
    expect(bought.status).toBe("SOLD");

    const wallet = await prisma.wallet.findUniqueOrThrow({ where: { id: buyerWalletId } });
    // 9 кВт·ч × 0,30 = 2,70 держатся в резерве, баланс пока цел.
    expect(num(wallet.reservedFiat)).toBe(2.7);
    expect(num(wallet.fiatBalance)).toBe(100);

    expect(await readOpenLots({ zoneId })).toHaveLength(0);
  });

  it("тот же ключ идемпотентности отдаёт тот же лот и не резервирует дважды", async () => {
    const lot = await openLot(9, 0.3);
    await buyLot(buyerId, lot.id, { purpose: null, idempotencyKey: "k-2" });
    const again = await buyLot(buyerId, lot.id, { purpose: null, idempotencyKey: "k-2" });
    expect(again.id).toBe(lot.id);

    const wallet = await prisma.wallet.findUniqueOrThrow({ where: { id: buyerWalletId } });
    expect(num(wallet.reservedFiat)).toBe(2.7);
  });

  it("двое одновременно — покупает один, второй получает отказ", async () => {
    const lot = await openLot(9, 0.3);
    const third = await prisma.user.create({
      data: { username: PREFIX + "buyer2", passwordHash: "x" },
    });
    const thirdWallet = await getOrCreateWallet(third.id, zoneId);
    await prisma.wallet.update({ where: { id: thirdWallet.id }, data: { fiatBalance: 100 } });

    const results = await Promise.allSettled([
      buyLot(buyerId, lot.id, { purpose: null, idempotencyKey: "race-a" }),
      buyLot(third.id, lot.id, { purpose: null, idempotencyKey: "race-b" }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);

    await prisma.wallet.deleteMany({ where: { ownerUserId: third.id } });
    await prisma.user.delete({ where: { id: third.id } });
  });

  it("без денег лот не покупается, и резерв не трогается", async () => {
    await prisma.wallet.update({ where: { id: buyerWalletId }, data: { fiatBalance: 1 } });
    const lot = await openLot(9, 0.3);
    await expect(
      buyLot(buyerId, lot.id, { purpose: null, idempotencyKey: "k-3" }),
    ).rejects.toBeInstanceOf(LotError);

    const wallet = await prisma.wallet.findUniqueOrThrow({ where: { id: buyerWalletId } });
    expect(num(wallet.reservedFiat)).toBe(0);
    expect((await prisma.storageLot.findUniqueOrThrow({ where: { id: lot.id } })).status).toBe(
      "OPEN",
    );
  });

  // Денег хватает ровно на один лот. До удержания одним оператором оба
  // чтения видели одно и то же «свободно», и покупатель уносил два лота за
  // деньги, которых хватало на один.
  it("два лота разом на деньги под один — уходит один", async () => {
    await prisma.wallet.update({ where: { id: buyerWalletId }, data: { fiatBalance: 1.5 } });
    const first = await openLot(4, 0.3);
    const second = await openLot(4, 0.3);

    const results = await Promise.allSettled([
      buyLot(buyerId, first.id, { purpose: null, idempotencyKey: "two-a" }),
      buyLot(buyerId, second.id, { purpose: null, idempotencyKey: "two-b" }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);

    const wallet = await prisma.wallet.findUniqueOrThrow({ where: { id: buyerWalletId } });
    expect(num(wallet.reservedFiat)).toBe(1.2);
  });

  it("свой же лот купить нельзя", async () => {
    const lot = await openLot(9, 0.3);
    await expect(
      buyLot(sellerId, lot.id, { purpose: null, idempotencyKey: "k-4" }),
    ).rejects.toBeInstanceOf(LotError);
  });
});

describe("поставка по лоту", () => {
  const hour = (h: number) => new Date(Date.UTC(2026, 11, 19, h, 0, 0));

  async function soldLot(offeredKwh = 9, pricePerKwh = 0.3) {
    const lot = await openLot(offeredKwh, pricePerKwh);
    return buyLot(buyerId, lot.id, { purpose: null, idempotencyKey: `buy-${lot.id}` });
  }

  it("идёт долями окна: три часа по три кВт·ч", async () => {
    const lot = await soldLot(9, 0.3);

    const first = await deliverLots(zoneId, hour(18));
    expect(first).toHaveLength(1);
    expect(first[0].amountKwh).toBe(3);

    const row = await prisma.storageLot.findUniqueOrThrow({ where: { id: lot.id } });
    expect(num(row.deliveredKwh)).toBe(3);

    // Энергия у покупателя, деньги у продавца, резерв покупателя уменьшился.
    const buyer = await prisma.wallet.findUniqueOrThrow({ where: { id: buyerWalletId } });
    const seller = await prisma.wallet.findUniqueOrThrow({ where: { id: sellerWalletId } });
    expect(num(buyer.kwhBalance)).toBe(3);
    expect(num(buyer.reservedFiat)).toBe(1.8);
    expect(num(buyer.fiatBalance)).toBe(99.1);
    expect(num(seller.fiatBalance)).toBeGreaterThan(0);
  });

  it("повторный проход того же интервала второй поставки не делает", async () => {
    const lot = await soldLot(9, 0.3);
    await deliverLots(zoneId, hour(18));
    const again = await deliverLots(zoneId, hour(18));
    expect(again).toHaveLength(0);
    expect(
      await prisma.storageLotDelivery.count({ where: { lotId: lot.id } }),
    ).toBe(1);
  });

  it("недоданное в первый час догоняется во второй", async () => {
    // В батарее 6 кВт·ч, а неприкосновенный запас — 4 (20% от 20), поэтому
    // отдать можно только 2: первый час недоберёт.
    await fillStorage(6);
    const lot = await soldLot(9, 0.3);

    const first = await deliverLots(zoneId, hour(18));
    expect(first[0].amountKwh).toBe(2);

    await fillStorage(16);
    const second = await deliverLots(zoneId, hour(19));
    // Доля двух часов — 6 кВт·ч, отдано 2, значит догон до 6 минус мощность:
    // за час из батареи выходит не больше 5 кВт·ч.
    expect(second[0].amountKwh).toBe(4);
    expect(num((await prisma.storageLot.findUniqueOrThrow({ where: { id: lot.id } })).deliveredKwh)).toBe(6);
  });

  it("мощность объекта ограничивает час сильнее, чем доля окна", async () => {
    const lot = await openLot(15, 0.3);
    await buyLot(buyerId, lot.id, { purpose: null, idempotencyKey: "power" });
    const first = await deliverLots(zoneId, hour(18));
    // Доля — 5 кВт·ч, мощность 5 кВт за час — ровно 5.
    expect(first[0].amountKwh).toBe(5);
  });

  it("пустое хранилище — поставки нет, и это не ошибка", async () => {
    await fillStorage(0);
    await soldLot(9, 0.3);
    const result = await deliverLots(zoneId, hour(18));
    expect(result).toHaveLength(1);
    expect(result[0].amountKwh).toBe(0);
  });

  it("за пределами окна лот не поставляется", async () => {
    await soldLot(9, 0.3);
    expect(await deliverLots(zoneId, hour(17))).toHaveLength(0);
    expect(await deliverLots(zoneId, hour(21))).toHaveLength(0);
  });

  it("непроданный лот не поставляется", async () => {
    await openLot(9, 0.3);
    expect(await deliverLots(zoneId, hour(18))).toHaveLength(0);
  });
});

describe("закрытие окна", () => {
  const after = new Date(Date.UTC(2026, 11, 19, 22, 0, 0));

  it("проданный лот после окна закрывается, остаток резерва возвращается", async () => {
    const lot = await openLot(9, 0.3);
    await buyLot(buyerId, lot.id, { purpose: null, idempotencyKey: "close-1" });
    await deliverLots(zoneId, new Date(Date.UTC(2026, 11, 19, 18, 0, 0)));

    const closed = await closeLots(after);
    expect(closed.settled).toBe(1);

    const row = await prisma.storageLot.findUniqueOrThrow({ where: { id: lot.id } });
    expect(row.status).toBe("SETTLED");
    expect(num(row.reservedFiat)).toBe(0);

    const wallet = await prisma.wallet.findUniqueOrThrow({ where: { id: buyerWalletId } });
    expect(num(wallet.reservedFiat)).toBe(0);
    // Заплачено только за поставленные 3 кВт·ч.
    expect(num(wallet.fiatBalance)).toBe(99.1);
  });

  it("никем не купленный лот после окна истекает", async () => {
    const lot = await openLot(9, 0.3);
    const closed = await closeLots(after);
    expect(closed.expired).toBe(1);
    expect((await prisma.storageLot.findUniqueOrThrow({ where: { id: lot.id } })).status).toBe(
      "EXPIRED",
    );
  });

  it("окно, которое ещё не кончилось, не закрывается", async () => {
    await openLot(9, 0.3);
    const closed = await closeLots(NOW);
    expect(closed.settled + closed.expired).toBe(0);
  });

  it("надёжность продавца считается по закрытым лотам", async () => {
    expect(await sellerReliability(sellerId)).toBeNull();

    const lot = await openLot(9, 0.3);
    await buyLot(buyerId, lot.id, { purpose: null, idempotencyKey: "rel-1" });
    await deliverLots(zoneId, new Date(Date.UTC(2026, 11, 19, 18, 0, 0)));
    await closeLots(after);

    // Обещано 9, поставлено 3 ⇒ треть.
    expect(await sellerReliability(sellerId)).toBeCloseTo(33.3, 1);
  });
});
