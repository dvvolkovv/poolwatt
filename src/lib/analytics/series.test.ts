import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";

import { readEnergySeries } from "./series";

// Фикстура того же устройства, что у карты энергии: своя страна, свои коды
// зон, фиксированный момент в прошлом — прогон идёт по одной базе с соседями.
const PREFIX = "analytics-series-";
const BIG = "ASERBIG";
const SMALL = "ASERSMALL";
const COUNTRY = "ZW";
const SMALL_COUNTRY = "ZV";
const NOW = new Date("2026-06-15T12:00:00.000Z");

let bigZoneId = "";
let smallZoneId = "";
const bigAssetIds: string[] = [];
let smallAssetId = "";

async function cleanup() {
  const codes = { in: [BIG, SMALL] };
  await prisma.meterReading.deleteMany({ where: { zone: { code: codes } } });
  await prisma.asset.deleteMany({ where: { gridZone: { code: codes } } });
  await prisma.company.deleteMany({ where: { legalName: { startsWith: PREFIX } } });
  await prisma.gridZone.deleteMany({ where: { code: codes } });
}

function atUtc(day: number, hour: number): Date {
  return new Date(Date.UTC(2026, 5, day, hour, 0, 0));
}

async function reading(assetId: string, zoneId: string, day: number, hour: number, kwh: number) {
  const start = atUtc(day, hour);
  await prisma.meterReading.create({
    data: {
      assetId,
      zoneId,
      intervalStart: start,
      intervalEnd: new Date(start.getTime() + 3_600_000),
      energyKwh: kwh,
      source: "manual",
      validationStatus: "VALID",
    },
  });
}

beforeAll(async () => {
  await cleanup();
  const big = await prisma.gridZone.create({
    data: { code: BIG, country: COUNTRY, name: PREFIX + "big", currency: "EUR", intervalMinutes: 60 },
  });
  bigZoneId = big.id;
  const small = await prisma.gridZone.create({
    data: { code: SMALL, country: SMALL_COUNTRY, name: PREFIX + "small", currency: "EUR", intervalMinutes: 60 },
  });
  smallZoneId = small.id;

  const company = await prisma.company.create({
    data: {
      legalName: PREFIX + "company",
      country: "SK",
      regNumber: PREFIX + "1",
      type: "PRODUCER",
      kybStatus: "APPROVED",
    },
  });

  // В большой зоне три объекта разных типов — на разрез по типу источника.
  for (const kind of ["SOLAR", "WIND", "STORAGE"] as const) {
    const asset = await prisma.asset.create({
      data: {
        companyId: company.id,
        kind,
        name: `${PREFIX}${kind}`,
        capacityKw: 10,
        storageKwh: kind === "STORAGE" ? 20 : null,
        gridZoneId: bigZoneId,
        status: "ACTIVE",
      },
    });
    bigAssetIds.push(asset.id);
  }
  const lonely = await prisma.asset.create({
    data: {
      companyId: company.id,
      kind: "SOLAR",
      name: PREFIX + "lonely",
      capacityKw: 8,
      gridZoneId: smallZoneId,
      status: "ACTIVE",
    },
  });
  smallAssetId = lonely.id;

  // Три дня подряд, чтобы ряд по суткам был рядом, а не точкой.
  await reading(bigAssetIds[0], bigZoneId, 13, 10, 60); // солнце
  await reading(bigAssetIds[1], bigZoneId, 14, 3, 25); // ветер ночью
  await reading(bigAssetIds[2], bigZoneId, 14, 20, 15); // хранилище
  await reading(bigAssetIds[0], bigZoneId, 15, 10, 40);
  // Одинокий объект малой зоны: в ряды не попадает, правило о малых зонах.
  await reading(smallAssetId, smallZoneId, 15, 10, 1000);
});

afterAll(cleanup);

describe("readEnergySeries", () => {
  it("даёт ряд по суткам, которого нет на открытой карте", async () => {
    const series = await readEnergySeries({ days: 7, breakdown: true, now: NOW });

    expect(series.daily).toHaveLength(7);
    const byDay = new Map(series.daily.map((row) => [row.day.toISOString().slice(0, 10), row]));
    expect(byDay.get("2026-06-13")?.producedKwh).toBe(60);
    expect(byDay.get("2026-06-14")?.producedKwh).toBe(40); // 25 + 15
    expect(byDay.get("2026-06-15")?.producedKwh).toBe(40); // одинокая зона не в счёт
    expect(byDay.get("2026-06-12")?.producedKwh).toBe(0);

    // Сутки идут по возрастанию — ряд, а не мешок.
    const stamps = series.daily.map((row) => row.day.getTime());
    expect([...stamps].sort((a, b) => a - b)).toEqual(stamps);
  });

  it("разрезает выработку по типу источника", async () => {
    const series = await readEnergySeries({ days: 7, breakdown: true, now: NOW });
    const kinds = Object.fromEntries(series.kinds.map((row) => [row.kind, row.producedKwh]));
    expect(kinds.SOLAR).toBe(100);
    expect(kinds.WIND).toBe(25);
    expect(kinds.STORAGE).toBe(15);
    // Типа, которого в сети нет, в разрезе нет тоже.
    expect(kinds.BIOGAS).toBeUndefined();
  });

  it("без права на разрез его не отдаёт вовсе", async () => {
    const series = await readEnergySeries({ days: 7, breakdown: false, now: NOW });
    expect(series.kinds).toEqual([]);
    // Ряд по суткам остаётся: он входит в любой план.
    expect(series.daily).toHaveLength(7);
  });

  it("зоны и часы приходят те же, что на открытой карте", async () => {
    const series = await readEnergySeries({ days: 7, breakdown: false, now: NOW });
    expect(series.zones.some((z) => z.code === BIG)).toBe(true);
    expect(series.hours).toHaveLength(24);
    expect(series.hiddenZones).toBeGreaterThanOrEqual(1);
  });

  it("глубину назначает план, а не просьба клиента", async () => {
    const series = await readEnergySeries({ days: 400, breakdown: false, now: NOW, maxDays: 30 });
    expect(series.days).toBe(30);
    expect(series.daily).toHaveLength(30);
  });
});
