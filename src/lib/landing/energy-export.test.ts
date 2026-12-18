import { describe, expect, it } from "vitest";

import type { EnergyAnalytics } from "./energy-analytics";
import { energyMapCsv, energyMapFilename } from "./energy-export";

function flow(produced: number, traded: number) {
  return {
    producedKwh: produced,
    consumedKwh: 1,
    tradedKwh: traded,
    surplusKwh: Math.max(0, produced - traded),
    bankedKwh: 2,
    releasedKwh: 3,
  };
}

const MAP: EnergyAnalytics = {
  from: new Date("2026-06-08T12:00:00.000Z"),
  to: new Date("2026-06-15T12:00:00.000Z"),
  days: 7,
  countries: [
    {
      country: "SK",
      zoneCount: 1,
      assetCount: 3,
      storedKwh: 15,
      storageCapacityKwh: 60,
      ...flow(140, 25),
    },
  ],
  zones: [
    {
      zoneId: "z1",
      // Ячейка, которую таблица прочла бы как формулу, если её не закрыть.
      code: "=SUM(A1)",
      country: "SK",
      name: "Zone one",
      currency: "EUR",
      price: 0.22,
      priceAt: new Date("2026-06-15T11:00:00.000Z"),
      assetCount: 3,
      storedKwh: 15,
      storageCapacityKwh: 60,
      hourlyVisible: true,
      ...flow(140, 25),
    },
  ],
  hours: Array.from({ length: 24 }, (_, hour) => ({
    hour,
    ...flow(hour === 10 ? 100 : 0, hour === 10 ? 25 : 0),
  })),
  daily: [],
  kinds: [],
  hiddenZones: 1,
};

describe("energyMapCsv", () => {
  const csv = energyMapCsv(MAP);
  const lines = csv.split("\r\n").filter(Boolean);

  it("начинается с BOM и шапки", () => {
    expect(csv.startsWith("﻿")).toBe(true);
    expect(lines[0]).toContain('"section"');
    expect(lines[0]).toContain('"produced_kwh"');
    expect(lines[0]).toContain('"surplus_kwh"');
  });

  it("держит три раздела в одном файле", () => {
    const sections = lines.slice(1).map((line) => line.split(";")[0]);
    expect(sections).toContain('"country"');
    expect(sections).toContain('"zone"');
    expect(sections).toContain('"hour"');
    // 1 страна + 1 зона + 24 часа
    expect(lines).toHaveLength(1 + 1 + 1 + 24);
  });

  it("закрывает ячейку, которую таблица прочла бы как формулу", () => {
    expect(csv).toContain("'=SUM(A1)");
  });

  it("числа пишутся запятой, как ждут Excel и бухгалтерия", () => {
    expect(csv).toContain('"140,000"');
    expect(csv).toContain('"0,2200"');
  });

  it("час суток виден числом, а не датой", () => {
    const hourLine = lines.find((line) => line.startsWith('"hour";"10"'));
    expect(hourLine).toBeDefined();
    expect(hourLine).toContain('"100,000"');
  });
});

describe("разделы подписчика", () => {
  const full = energyMapCsv({
    ...MAP,
    daily: [{ day: new Date("2026-06-14T00:00:00.000Z"), ...flow(60, 10) }],
    kinds: [{ kind: "SOLAR", producedKwh: 100, assetCount: 2 }],
  });

  it("добавляет сутки и типы источника, когда они есть", () => {
    expect(full).toContain('"day";"2026-06-14"');
    expect(full).toContain('"kind";"SOLAR"');
  });

  it("на открытой карте этих разделов нет вовсе", () => {
    expect(energyMapCsv(MAP)).not.toContain('"day";');
    expect(energyMapCsv(MAP)).not.toContain('"kind";');
  });
});

describe("energyMapFilename", () => {
  it("называет дату и период", () => {
    expect(energyMapFilename(MAP)).toBe("poolwatt-energy-map-2026-06-15-7d.csv");
  });
});
