import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";

import { readEnergyMap } from "./energy-map";
import { readTrustNumbers } from "./trust";

const PREFIX = "landing-map-";
const RICH = "LMAPRICH"; // зона с выработкой, хранилищем и сделкой
const BARE = "LMAPBARE"; // зона без единого действующего объекта

let richZoneId = "";
let bareZoneId = "";
let richAssetId = "";

async function cleanup() {
  const codes = { in: [RICH, BARE] };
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

beforeAll(async () => {
  await cleanup();
  const rich = await prisma.gridZone.create({
    data: {
      code: RICH,
      country: "SK",
      name: PREFIX + "rich",
      currency: "EUR",
      intervalMinutes: 60,
      spotPrice: 0.21,
      spotPriceAt: new Date(),
    },
  });
  richZoneId = rich.id;
  const bare = await prisma.gridZone.create({
    data: {
      code: BARE,
      country: "LT",
      name: PREFIX + "bare",
      currency: "EUR",
      intervalMinutes: 60,
    },
  });
  bareZoneId = bare.id;

  const company = await prisma.company.create({
    data: {
      legalName: PREFIX + "company",
      country: "SK",
      regNumber: PREFIX + "1",
      type: "PRODUCER",
      kybStatus: "APPROVED",
    },
  });

  const active = await prisma.asset.create({
    data: {
      companyId: company.id,
      kind: "STORAGE",
      name: PREFIX + "bank",
      capacityKw: 5,
      storageKwh: 20,
      storedKwh: 12,
      gridZoneId: richZoneId,
      status: "ACTIVE",
    },
  });
  richAssetId = active.id;

  // Черновик в той же зоне: ни в счёт объектов, ни в запас он попасть не
  // должен — на карте стоит только то, что работает.
  await prisma.asset.create({
    data: {
      companyId: company.id,
      kind: "STORAGE",
      name: PREFIX + "draft",
      capacityKw: 5,
      storageKwh: 50,
      storedKwh: 40,
      gridZoneId: richZoneId,
      status: "DRAFT",
    },
  });

  // Объект без зоны в «пустой» зоне не заводим вовсе — она и проверяет, что
  // зона без объектов на карту не попадает.
  const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
  await prisma.meterReading.create({
    data: {
      assetId: richAssetId,
      zoneId: richZoneId,
      intervalStart: hourAgo,
      intervalEnd: new Date(hourAgo.getTime() + 60 * 60 * 1000),
      energyKwh: 30,
      source: "manual",
      validationStatus: "VALID",
    },
  });
  // Непроверенное показание — в выработку не идёт.
  const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
  await prisma.meterReading.create({
    data: {
      assetId: richAssetId,
      zoneId: richZoneId,
      intervalStart: twoHoursAgo,
      intervalEnd: new Date(twoHoursAgo.getTime() + 60 * 60 * 1000),
      energyKwh: 100,
      source: "manual",
      validationStatus: "RECEIVED",
    },
  });
  // Старое показание — за пределами суток.
  const weekAgo = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
  await prisma.meterReading.create({
    data: {
      assetId: richAssetId,
      zoneId: richZoneId,
      intervalStart: weekAgo,
      intervalEnd: new Date(weekAgo.getTime() + 60 * 60 * 1000),
      energyKwh: 500,
      source: "manual",
      validationStatus: "VALID",
    },
  });

  const user = await prisma.user.create({
    data: { username: PREFIX + "owner", passwordHash: "x" },
  });
  const wallet = await prisma.wallet.create({
    data: {
      zoneId: richZoneId,
      ownerUserId: user.id,
    },
  });
  const buy = await prisma.order.create({
    data: {
      zoneId: richZoneId,
      walletId: wallet.id,
      side: "BUY",
      type: "LIMIT",
      amountKwh: 10,
      filledKwh: 10,
      limitPrice: 0.2,
      status: "FILLED",
    },
  });
  const sell = await prisma.order.create({
    data: {
      zoneId: richZoneId,
      walletId: wallet.id,
      side: "SELL",
      type: "LIMIT",
      amountKwh: 10,
      filledKwh: 10,
      limitPrice: 0.2,
      status: "FILLED",
    },
  });
  await prisma.trade.create({
    data: {
      zoneId: richZoneId,
      buyOrderId: buy.id,
      sellOrderId: sell.id,
      amountKwh: 10,
      price: 0.2,
    },
  });
});

afterAll(cleanup);

describe("readEnergyMap", () => {
  it("считает выработку, запас и профицит по зоне", async () => {
    const rows = await readEnergyMap();
    const row = rows.find((r) => r.code === RICH);
    expect(row).toBeDefined();
    expect(row!.producedKwh).toBe(30);
    expect(row!.soldKwh).toBe(10);
    expect(row!.surplusKwh).toBe(20);
    expect(row!.price).toBe(0.21);
    expect(row!.country).toBe("SK");
  });

  it("берёт запас и ёмкость только у действующих объектов", async () => {
    const row = (await readEnergyMap()).find((r) => r.code === RICH)!;
    expect(row.storedKwh).toBe(12);
    expect(row.storageCapacityKwh).toBe(20);
    expect(row.assetCount).toBe(1);
  });

  it("зону без действующих объектов не показывает", async () => {
    const rows = await readEnergyMap();
    expect(rows.map((r) => r.code)).not.toContain(BARE);
    expect(bareZoneId).not.toBe("");
  });

  it("профицит не уходит в минус, когда продано больше выработанного", async () => {
    const buy = await prisma.order.create({
      data: {
        zoneId: richZoneId,
        walletId: (await prisma.wallet.findFirstOrThrow({
          where: { zoneId: richZoneId },
        })).id,
        side: "BUY",
        type: "LIMIT",
        amountKwh: 90,
        filledKwh: 90,
        limitPrice: 0.2,
        status: "FILLED",
      },
    });
    const sell = await prisma.order.create({
      data: {
        zoneId: richZoneId,
        walletId: buy.walletId,
        side: "SELL",
        type: "LIMIT",
        amountKwh: 90,
        filledKwh: 90,
        limitPrice: 0.2,
        status: "FILLED",
      },
    });
    const trade = await prisma.trade.create({
      data: {
        zoneId: richZoneId,
        buyOrderId: buy.id,
        sellOrderId: sell.id,
        amountKwh: 90,
        price: 0.2,
      },
    });
    try {
      const row = (await readEnergyMap()).find((r) => r.code === RICH)!;
      expect(row.soldKwh).toBe(100);
      expect(row.surplusKwh).toBe(0);
    } finally {
      await prisma.trade.delete({ where: { id: trade.id } });
      await prisma.order.deleteMany({ where: { id: { in: [buy.id, sell.id] } } });
    }
  });

  it("зоны идут от большего профицита к меньшему", async () => {
    const rows = await readEnergyMap();
    const surplus = rows.map((r) => r.surplusKwh);
    expect([...surplus].sort((a, b) => b - a)).toEqual(surplus);
  });
});

describe("readTrustNumbers", () => {
  it("считает страны по зонам и не выдумывает контрактов", async () => {
    const numbers = await readTrustNumbers();
    expect(numbers.countries).toBeGreaterThanOrEqual(2);
    expect(numbers.approvedCompanies).toBeGreaterThanOrEqual(1);
    expect(numbers.mintedKwh).toBeGreaterThanOrEqual(0);
    expect(numbers.points).toBeGreaterThanOrEqual(0);
    expect(numbers.smartContracts).toBeNull();
    expect(numbers.reserveCapital).toBeNull();
  });
});
