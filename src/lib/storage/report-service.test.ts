import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";

import { priceCurve, readStorageReport } from "./report-service";

const PREFIX = "storage-report-";
const ZONE = "STORREP";

let zoneId = "";
let assetId = "";

async function cleanup() {
  await prisma.auditLog.deleteMany({ where: { entityId: assetId || "—" } });
  await prisma.zoneSpotPrice.deleteMany({ where: { zone: { code: ZONE } } });
  await prisma.asset.deleteMany({ where: { gridZone: { code: ZONE } } });
  await prisma.company.deleteMany({ where: { legalName: { startsWith: PREFIX } } });
  await prisma.gridZone.deleteMany({ where: { code: ZONE } });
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
      spotPrice: 0.18,
    },
  });
  zoneId = zone.id;
  const company = await prisma.company.create({
    data: {
      legalName: PREFIX + "company",
      country: "SK",
      regNumber: PREFIX + "1",
      type: "PRODUCER",
      kybStatus: "APPROVED",
    },
  });
  const asset = await prisma.asset.create({
    data: {
      companyId: company.id,
      kind: "STORAGE",
      name: PREFIX + "bank",
      capacityKw: 5,
      storageKwh: 20,
      storedKwh: 12,
      reserveSocPct: 20,
      maxSocPct: 90,
      gridZoneId: zoneId,
      status: "ACTIVE",
      storagePlanOn: true,
      chargeBelowPrice: 0.1,
      dischargeAbovePrice: 0.2,
    },
  });
  assetId = asset.id;
});

afterAll(cleanup);

describe("priceCurve", () => {
  it("без прогноза и без сделок берёт одну цену зоны и говорит об этом", async () => {
    const curve = await priceCurve(zoneId, 6, new Date());
    expect(curve.source).toBe("flat");
    expect(curve.points).toHaveLength(6);
    expect(curve.points.every((p) => p.price === 0.18)).toBe(true);
  });

  it("прогноз зоны важнее всего остального", async () => {
    const now = new Date();
    await prisma.zoneSpotPrice.create({
      data: {
        zoneId,
        intervalStart: new Date(now.getTime() + 3_600_000),
        price: 0.33,
        currency: "EUR",
        source: "test",
      },
    });
    try {
      const curve = await priceCurve(zoneId, 6, now);
      expect(curve.source).toBe("forecast");
      expect(curve.points[0].price).toBeCloseTo(0.33, 4);
    } finally {
      await prisma.zoneSpotPrice.deleteMany({ where: { zoneId } });
    }
  });

  it("зона без цены вовсе — пустой ряд, а не выдуманный", async () => {
    await prisma.gridZone.update({ where: { id: zoneId }, data: { spotPrice: null } });
    try {
      const curve = await priceCurve(zoneId, 6, new Date());
      expect(curve.source).toBe("none");
      expect(curve.points).toEqual([]);
    } finally {
      await prisma.gridZone.update({ where: { id: zoneId }, data: { spotPrice: 0.18 } });
    }
  });
});

describe("readStorageReport", () => {
  it("показывает запас, свободное место и то, что можно отдать", async () => {
    const report = await readStorageReport(assetId);

    expect(report.storedKwh).toBeCloseTo(12, 3);
    expect(report.socPct).toBe(60);
    // Резерв 20% от 20 кВт·ч — отдать можно восемь.
    expect(report.releasableKwh).toBeCloseTo(8, 3);
    // Потолок 90% — долить можно шесть.
    expect(report.roomKwh).toBeCloseTo(6, 3);
    expect(report.planOn).toBe(true);
    expect(report.currency).toBe("EUR");
  });

  it("считает запасённое и отданное по журналу, а не на глаз", async () => {
    await prisma.auditLog.createMany({
      data: [
        {
          actor: "system",
          entity: "Asset",
          entityId: assetId,
          action: "storage.banked",
          after: { amountKwh: 4 },
        },
        {
          actor: "system",
          entity: "Asset",
          entityId: assetId,
          action: "dispatch.reserve.charged",
          after: { amountKwh: 1.5 },
        },
        {
          actor: "system",
          entity: "Asset",
          entityId: assetId,
          action: "storage.released",
          after: { amountKwh: 3 },
        },
      ],
    });

    const report = await readStorageReport(assetId);

    expect(report.bankedKwh).toBeCloseTo(5.5, 3);
    expect(report.releasedKwh).toBeCloseTo(3, 3);
  });

  it("при одной цене зоны план ничего не делает — и это честно видно", async () => {
    // 0,18 между порогами 0,1 и 0,2: ни дёшево, ни дорого.
    const report = await readStorageReport(assetId);
    expect(report.priceSource).toBe("flat");
    expect(report.plan.steps.every((step) => step.action === "hold")).toBe(true);
    expect(report.plan.expectedProfit).toBe(0);
  });

  it("дорогой прогноз даёт план отдачи и ожидаемую выгоду", async () => {
    const now = new Date();
    await prisma.zoneSpotPrice.createMany({
      data: [1, 2, 3].map((step) => ({
        zoneId,
        intervalStart: new Date(now.getTime() + step * 3_600_000),
        price: 0.3,
        currency: "EUR",
        source: "test",
      })),
    });
    try {
      const report = await readStorageReport(assetId, now);
      expect(report.priceSource).toBe("forecast");
      expect(report.plan.dischargeKwh).toBeCloseTo(8, 3);
      expect(report.plan.expectedProfit).toBeCloseTo(2.4, 2);
    } finally {
      await prisma.zoneSpotPrice.deleteMany({ where: { zoneId } });
    }
  });
});
