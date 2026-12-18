import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";

import {
  MIN_ASSETS_FOR_HOURLY,
  periodFrom,
  readEnergyAnalytics,
} from "./energy-analytics";

// Три зоны: в большой достаточно объектов для почасового разреза, в малой —
// нет, в пустой нет ни одного действующего. Четвёртая величина — вторая
// страна, чтобы разрез «по регионам» был не одной строкой.
const PREFIX = "energy-an-";
const BIG = "EANBIG";
// ZZ/ZY/ZX — коды, зарезервированные ISO за внутренним употреблением: ни один
// другой тест и ни одна живая зона их не занимает, а прогон идёт по одной базе.
const BIG_COUNTRY = "ZZ";
const SMALL_COUNTRY = "ZY";
const EMPTY_COUNTRY = "ZX";
const SMALL = "EANSMALL";
const EMPTY = "EANEMPTY";
const CODES = [BIG, SMALL, EMPTY];

const NOW = new Date("2026-06-15T12:00:00.000Z");

let bigZoneId = "";
let smallZoneId = "";
let emptyZoneId = "";
const bigAssetIds: string[] = [];
let smallAssetId = "";
let walletId = "";

async function cleanup() {
  const codes = { in: CODES };
  await prisma.auditLog.deleteMany({
    where: { entity: "Asset", entityId: { in: [...bigAssetIds, smallAssetId] } },
  });
  await prisma.payment.deleteMany({ where: { zone: { code: codes } } });
  await prisma.trade.deleteMany({ where: { zone: { code: codes } } });
  await prisma.order.deleteMany({ where: { zone: { code: codes } } });
  await prisma.energyToken.deleteMany({ where: { zone: { code: codes } } });
  await prisma.meterReading.deleteMany({ where: { zone: { code: codes } } });
  await prisma.asset.deleteMany({ where: { gridZone: { code: codes } } });
  await prisma.wallet.deleteMany({ where: { zone: { code: codes } } });
  await prisma.company.deleteMany({
    where: { legalName: { startsWith: PREFIX } },
  });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
  await prisma.gridZone.deleteMany({ where: { code: codes } });
}

/** Момент в окне суток, которое кончается в NOW (15.06 12:00 UTC). */
function atUtc(day: number, hour: number, minute = 0): Date {
  return new Date(Date.UTC(2026, 5, day, hour, minute, 0));
}

/** Показание в конкретный час суток — час и есть то, что проверяется. */
async function reading(
  assetId: string,
  zoneId: string,
  day: number,
  hourUtc: number,
  kwh: number,
  status: "VALID" | "RECEIVED" = "VALID",
) {
  const start = atUtc(day, hourUtc);
  await prisma.meterReading.create({
    data: {
      assetId,
      zoneId,
      intervalStart: start,
      intervalEnd: new Date(start.getTime() + 3_600_000),
      energyKwh: kwh,
      source: "manual",
      validationStatus: status,
    },
  });
}

beforeAll(async () => {
  await cleanup();

  const big = await prisma.gridZone.create({
    data: {
      code: BIG,
      country: BIG_COUNTRY,
      name: PREFIX + "big",
      currency: "EUR",
      intervalMinutes: 60,
      spotPrice: 0.22,
      spotPriceAt: NOW,
    },
  });
  bigZoneId = big.id;
  const small = await prisma.gridZone.create({
    data: {
      code: SMALL,
      country: SMALL_COUNTRY,
      name: PREFIX + "small",
      currency: "EUR",
      intervalMinutes: 60,
    },
  });
  smallZoneId = small.id;
  const empty = await prisma.gridZone.create({
    data: {
      code: EMPTY,
      country: EMPTY_COUNTRY,
      name: PREFIX + "empty",
      currency: "EUR",
      intervalMinutes: 60,
    },
  });
  emptyZoneId = empty.id;

  const company = await prisma.company.create({
    data: {
      legalName: PREFIX + "company",
      country: "SK",
      regNumber: PREFIX + "1",
      type: "PRODUCER",
      kybStatus: "APPROVED",
    },
  });

  // Большая зона: ровно столько объектов, сколько нужно для почасового
  // разреза, и ни одним больше — так проверяется сама граница.
  for (let i = 0; i < MIN_ASSETS_FOR_HOURLY; i += 1) {
    const asset = await prisma.asset.create({
      data: {
        companyId: company.id,
        kind: "STORAGE",
        name: `${PREFIX}big-${i}`,
        capacityKw: 10,
        storageKwh: 20,
        storedKwh: 5,
        gridZoneId: bigZoneId,
        status: "ACTIVE",
      },
    });
    bigAssetIds.push(asset.id);
  }
  // Малая зона: на один объект меньше границы.
  const small1 = await prisma.asset.create({
    data: {
      companyId: company.id,
      kind: "SOLAR",
      name: PREFIX + "small-1",
      capacityKw: 8,
      gridZoneId: smallZoneId,
      status: "ACTIVE",
    },
  });
  smallAssetId = small1.id;
  for (let i = 1; i < MIN_ASSETS_FOR_HOURLY - 1; i += 1) {
    await prisma.asset.create({
      data: {
        companyId: company.id,
        kind: "SOLAR",
        name: `${PREFIX}small-${i + 1}`,
        capacityKw: 8,
        gridZoneId: smallZoneId,
        status: "ACTIVE",
      },
    });
  }
  // Пустая зона: объект есть, но он черновик — на карту не идёт.
  await prisma.asset.create({
    data: {
      companyId: company.id,
      kind: "SOLAR",
      name: PREFIX + "draft",
      capacityKw: 8,
      gridZoneId: emptyZoneId,
      status: "DRAFT",
    },
  });

  // Выработка: в 10 часов 100 кВт·ч, в 20 часов 40, и одно непроверенное
  // показание, которое считаться не должно.
  await reading(bigAssetIds[0], bigZoneId, 15, 10, 100);
  await reading(bigAssetIds[1], bigZoneId, 14, 20, 40);
  await reading(bigAssetIds[2], bigZoneId, 14, 20, 7, "RECEIVED");
  await reading(smallAssetId, smallZoneId, 15, 10, 30);

  // Сделка на бирже в 10 часов: 25 кВт·ч ушло, остальное — профицит.
  const user = await prisma.user.create({
    data: { username: PREFIX + "trader", passwordHash: null },
  });
  const wallet = await prisma.wallet.create({
    data: { ownerUserId: user.id, zoneId: bigZoneId },
  });
  walletId = wallet.id;
  const buy = await prisma.order.create({
    data: {
      walletId,
      zoneId: bigZoneId,
      side: "BUY",
      type: "LIMIT",
      amountKwh: 25,
      filledKwh: 25,
      limitPrice: 0.2,
      status: "FILLED",
    },
  });
  const sell = await prisma.order.create({
    data: {
      walletId,
      zoneId: bigZoneId,
      side: "SELL",
      type: "LIMIT",
      amountKwh: 25,
      filledKwh: 25,
      limitPrice: 0.2,
      status: "FILLED",
    },
  });
  await prisma.trade.create({
    data: {
      zoneId: bigZoneId,
      buyOrderId: buy.id,
      sellOrderId: sell.id,
      amountKwh: 25,
      price: 0.2,
      executedAt: atUtc(15, 10, 30),
    },
  });

  // Потребление: зарядка на 12 кВт·ч в 19 часов, списанная по факту, и одна
  // незавершённая — её в потреблении быть не должно.
  await prisma.payment.create({
    data: {
      walletId,
      zoneId: bigZoneId,
      requestedKwh: 12,
      status: "CAPTURED",
      capturedAt: atUtc(14, 19, 10),
    },
  });
  await prisma.payment.create({
    data: {
      walletId,
      zoneId: bigZoneId,
      requestedKwh: 99,
      status: "INITIATED",
      createdAt: atUtc(14, 19, 20),
    },
  });

  // Движение хранилища: запасено 30 в 2 часа, отдано 18 в 18 часов.
  await prisma.auditLog.create({
    data: {
      actor: "system",
      entity: "Asset",
      entityId: bigAssetIds[0],
      action: "storage.banked",
      after: { amountKwh: 30 },
      at: atUtc(15, 2, 5),
    },
  });
  await prisma.auditLog.create({
    data: {
      actor: "system",
      entity: "Asset",
      entityId: bigAssetIds[0],
      action: "storage.released",
      after: { amountKwh: 18 },
      at: atUtc(14, 18, 5),
    },
  });
});

afterAll(cleanup);

describe("readEnergyAnalytics", () => {
  it("собирает зоны, страны и часы за период", async () => {
    const map = await readEnergyAnalytics(1, NOW);

    const bigZone = map.zones.find((z) => z.code === BIG);
    expect(bigZone).toBeDefined();
    expect(bigZone!.producedKwh).toBe(140); // непроверенное показание не в счёт
    expect(bigZone!.tradedKwh).toBe(25);
    expect(bigZone!.surplusKwh).toBe(115);
    expect(bigZone!.consumedKwh).toBe(12); // незавершённая оплата не в счёт
    expect(bigZone!.bankedKwh).toBe(30);
    expect(bigZone!.releasedKwh).toBe(18);
    expect(bigZone!.assetCount).toBe(MIN_ASSETS_FOR_HOURLY);
    expect(bigZone!.storedKwh).toBe(5 * MIN_ASSETS_FOR_HOURLY);
    expect(bigZone!.price).toBe(0.22);

    const big = map.countries.find((c) => c.country === BIG_COUNTRY);
    expect(big?.producedKwh).toBe(140);
    expect(big?.zoneCount).toBe(1);
    expect(big?.assetCount).toBe(MIN_ASSETS_FOR_HOURLY);
    const small = map.countries.find((c) => c.country === SMALL_COUNTRY);
    expect(small?.producedKwh).toBe(30);
  });

  it("не показывает зону без действующих объектов", async () => {
    const map = await readEnergyAnalytics(1, NOW);
    expect(map.zones.some((z) => z.code === EMPTY)).toBe(false);
    expect(map.countries.some((c) => c.country === EMPTY_COUNTRY)).toBe(false);
  });

  it("профицит не уходит в минус", async () => {
    const map = await readEnergyAnalytics(1, NOW);
    for (const zone of map.zones) expect(zone.surplusKwh).toBeGreaterThanOrEqual(0);
  });

  it("раскладывает сутки по часам", async () => {
    const map = await readEnergyAnalytics(1, NOW);
    expect(map.hours).toHaveLength(24);
    expect(map.hours.map((h) => h.hour)).toEqual([...Array(24).keys()]);

    const at10 = map.hours[10];
    expect(at10.producedKwh).toBe(100); // только большая зона: малая скрыта
    expect(at10.tradedKwh).toBe(25);
    expect(at10.surplusKwh).toBe(75);

    const at20 = map.hours[20];
    expect(at20.producedKwh).toBe(40);
    expect(at20.surplusKwh).toBe(40);

    expect(map.hours[19].consumedKwh).toBe(12);
    expect(map.hours[2].bankedKwh).toBe(30);
    expect(map.hours[18].releasedKwh).toBe(18);
    expect(map.hours[3].producedKwh).toBe(0);
  });

  it("скрывает почасовой профиль зоны, пока объектов мало", async () => {
    const map = await readEnergyAnalytics(1, NOW);

    const small = map.zones.find((z) => z.code === SMALL);
    expect(small?.hourlyVisible).toBe(false);
    expect(small?.producedKwh).toBe(30); // суточный итог остаётся
    expect(map.zones.find((z) => z.code === BIG)?.hourlyVisible).toBe(true);
    expect(map.hiddenZones).toBeGreaterThanOrEqual(1);

    // Выработка малой зоны в 10 часов в почасовой разрез не попала.
    expect(map.hours[10].producedKwh).toBe(100);
  });

  it("ставит зоны по профициту, от большего", async () => {
    const map = await readEnergyAnalytics(1, NOW);
    const surpluses = map.zones.map((z) => z.surplusKwh);
    expect([...surpluses].sort((a, b) => b - a)).toEqual(surpluses);
  });

  it("окно периода считается от now назад", async () => {
    const map = await readEnergyAnalytics(7, NOW);
    expect(map.days).toBe(7);
    expect(map.to.getTime()).toBe(NOW.getTime());
    expect(map.from.getTime()).toBe(NOW.getTime() - 7 * 24 * 3_600_000);
    // Те же показания попадают и в недельное окно.
    expect(map.zones.find((z) => z.code === BIG)?.producedKwh).toBe(140);
  });

  it("старше периода не считается", async () => {
    const later = new Date(NOW.getTime() + 10 * 24 * 3_600_000);
    const map = await readEnergyAnalytics(1, later);
    expect(map.zones.find((z) => z.code === BIG)?.producedKwh ?? 0).toBe(0);
  });
});

describe("periodFrom", () => {
  it("принимает только три периода, остальное — неделя", () => {
    expect(periodFrom("1")).toBe(1);
    expect(periodFrom("7")).toBe(7);
    expect(periodFrom("30")).toBe(30);
    expect(periodFrom("3650")).toBe(7);
    expect(periodFrom("0")).toBe(7);
    expect(periodFrom("-1")).toBe(7);
    expect(periodFrom("или")).toBe(7);
    expect(periodFrom(null)).toBe(7);
    expect(periodFrom(undefined)).toBe(7);
  });
});
