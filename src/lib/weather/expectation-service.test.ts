// §5 «сравнение с … погодными данными» — ожидание выработки из прогноза.
//
// Сеть здесь не трогается ни в одном случае: ответ Open-Meteo подаётся как
// записанный, ровно как у клиента ENTSO-E. Проверяется арифметика ожидания и
// то, для кого его вообще не бывает: ветру нужна кривая мощности турбины,
// биогазу погода безразлична, а объекту без координат прогноз брать негде.

import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import {
  PERFORMANCE_RATIO,
  expectedKwhFor,
  parseRadiation,
  readExpectation,
  refreshExpectations,
} from "./expectation-service";

const PREFIX = "test_weather_";
let zoneId: string;
let companyId: string;
let solarId: string;
let windId: string;
let noCoordsId: string;
let ownerId: string;

/** Записанный ответ Open-Meteo: два часа, ночь и полдень. */
const RECORDED = {
  latitude: 48.15,
  longitude: 17.11,
  hourly_units: { time: "iso8601", shortwave_radiation: "W/m²" },
  hourly: {
    time: ["2026-06-01T00:00", "2026-06-01T12:00"],
    shortwave_radiation: [0, 800],
  },
};

beforeAll(async () => {
  const owner = await prisma.user.create({
    data: { username: `${PREFIX}owner`, passwordHash: "x" },
  });
  ownerId = owner.id;

  zoneId = (
    await prisma.gridZone.create({
      data: {
        code: `${PREFIX}zone`,
        country: "SK",
        name: "Weather zone",
        currency: "EUR",
        intervalMinutes: 60,
      },
    })
  ).id;

  companyId = (
    await prisma.company.create({
      data: {
        legalName: `${PREFIX}co`,
        country: "SK",
        regNumber: `${PREFIX}reg`,
        type: "PRODUCER",
        ownerUserId: ownerId,
      },
    })
  ).id;

  solarId = (
    await prisma.asset.create({
      data: {
        companyId,
        gridZoneId: zoneId,
        kind: "SOLAR",
        name: "Roof",
        capacityKw: "10",
        latitude: 48.15,
        longitude: 17.11,
        status: "ACTIVE",
      },
    })
  ).id;

  windId = (
    await prisma.asset.create({
      data: {
        companyId,
        gridZoneId: zoneId,
        kind: "WIND",
        name: "Turbine",
        capacityKw: "10",
        latitude: 48.15,
        longitude: 17.11,
        status: "ACTIVE",
      },
    })
  ).id;

  noCoordsId = (
    await prisma.asset.create({
      data: {
        companyId,
        gridZoneId: zoneId,
        kind: "SOLAR",
        name: "Roof without a pin",
        capacityKw: "10",
        status: "ACTIVE",
      },
    })
  ).id;
});

beforeEach(async () => {
  await prisma.weatherExpectation.deleteMany({
    where: { asset: { companyId } },
  });
});

afterAll(async () => {
  await prisma.weatherExpectation.deleteMany({ where: { asset: { companyId } } });
  await prisma.asset.deleteMany({ where: { companyId } });
  await prisma.company.deleteMany({ where: { id: companyId } });
  await prisma.gridZone.deleteMany({ where: { id: zoneId } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
});

describe("expectedKwhFor", () => {
  it("1000 Вт/м² на 10 кВт за час — это 10 кВт·ч с поправкой на потери", () => {
    expect(expectedKwhFor({ capacityKw: 10, radiationWm2: 1000, minutes: 60 })).toBe(
      10 * PERFORMANCE_RATIO,
    );
  });

  it("половина радиации — половина ожидания", () => {
    expect(expectedKwhFor({ capacityKw: 10, radiationWm2: 500, minutes: 60 })).toBeCloseTo(
      5 * PERFORMANCE_RATIO,
      3,
    );
  });

  it("четверть часа — четверть ожидания", () => {
    expect(expectedKwhFor({ capacityKw: 10, radiationWm2: 1000, minutes: 15 })).toBeCloseTo(
      2.5 * PERFORMANCE_RATIO,
      3,
    );
  });

  it("ночью ноль, а не отрицательное число", () => {
    expect(expectedKwhFor({ capacityKw: 10, radiationWm2: 0, minutes: 60 })).toBe(0);
    expect(expectedKwhFor({ capacityKw: 10, radiationWm2: -5, minutes: 60 })).toBe(0);
  });
});

describe("parseRadiation", () => {
  it("читает часы и радиацию из ответа площадки", () => {
    const points = parseRadiation(RECORDED);
    expect(points).toHaveLength(2);
    expect(points[0].radiationWm2).toBe(0);
    expect(points[1].radiationWm2).toBe(800);
    expect(points[1].at.toISOString()).toBe("2026-06-01T12:00:00.000Z");
  });

  it("мусор вместо ответа — пусто, а не исключение", () => {
    expect(parseRadiation({})).toEqual([]);
    expect(parseRadiation({ hourly: { time: ["x"], shortwave_radiation: [] } })).toEqual([]);
  });
});

describe("refreshExpectations", () => {
  const fetchRecorded = async () => RECORDED;

  it("пишет ожидание солнечному объекту с координатами", async () => {
    const written = await refreshExpectations({ fetchForecast: fetchRecorded });
    expect(written).toBeGreaterThan(0);
    const noon = await readExpectation(solarId, new Date("2026-06-01T12:00:00.000Z"));
    expect(noon).toBeCloseTo(expectedKwhFor({ capacityKw: 10, radiationWm2: 800, minutes: 60 }), 3);
  });

  it("ветру и объекту без координат ожидания не бывает", async () => {
    await refreshExpectations({ fetchForecast: fetchRecorded });
    expect(await readExpectation(windId, new Date("2026-06-01T12:00:00.000Z"))).toBeNull();
    expect(await readExpectation(noCoordsId, new Date("2026-06-01T12:00:00.000Z"))).toBeNull();
  });

  it("повторный прогон перезаписывает тот же час, а не плодит строки", async () => {
    await refreshExpectations({ fetchForecast: fetchRecorded });
    await refreshExpectations({ fetchForecast: fetchRecorded });
    const rows = await prisma.weatherExpectation.count({ where: { assetId: solarId } });
    expect(rows).toBe(2);
  });

  it("площадка молчит — прежний прогноз остаётся на месте", async () => {
    await refreshExpectations({ fetchForecast: fetchRecorded });
    const before = await readExpectation(solarId, new Date("2026-06-01T12:00:00.000Z"));
    const written = await refreshExpectations({
      fetchForecast: async () => {
        throw new Error("open-meteo down");
      },
    });
    expect(written).toBe(0);
    expect(await readExpectation(solarId, new Date("2026-06-01T12:00:00.000Z"))).toBe(before);
  });

  it("интервал зоны короче часа — радиация часа распределяется по интервалам", async () => {
    await prisma.gridZone.update({ where: { id: zoneId }, data: { intervalMinutes: 15 } });
    await refreshExpectations({ fetchForecast: fetchRecorded });
    const quarter = await readExpectation(solarId, new Date("2026-06-01T12:15:00.000Z"));
    expect(quarter).toBeCloseTo(
      expectedKwhFor({ capacityKw: 10, radiationWm2: 800, minutes: 15 }),
      3,
    );
    await prisma.gridZone.update({ where: { id: zoneId }, data: { intervalMinutes: 60 } });
  });
});
