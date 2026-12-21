import { describe, expect, it } from "vitest";
import { renderSessionsCsv } from "./driver-sessions-csv";
import type { DriverSessionRow } from "./driver-sessions";

const row: DriverSessionRow = {
  id: "r1",
  hubId: "hubject",
  sessionId: "S-1",
  status: "SETTLED",
  evseId: "SK*ABC*E1001",
  locationName: "Centrum",
  locationAddress: "Hlavná 1",
  operatorName: "Sieť",
  timeZone: "Europe/Bratislava",
  currency: "EUR",
  holdAmount: 15,
  energyKwh: 21.5,
  driverCost: 9.15,
  startedAt: new Date("2026-12-19T09:00:00.000Z"),
  lastSeenAt: null,
  endedAt: new Date("2026-12-19T10:00:00.000Z"),
  createdAt: new Date("2026-12-19T08:59:00.000Z"),
  hasCdr: true,
};

describe("renderSessionsCsv", () => {
  it("шапка и строка на месте", () => {
    const csv = renderSessionsCsv([row]);
    const [header, first] = csv.split("\n");
    expect(header.split(";")[0]).toBe("started");
    expect(first).toContain('"Centrum"');
    expect(first).toContain('"21.500"');
  });

  it("колонка денег названа водительской: в ней не цена оператора", () => {
    const header = renderSessionsCsv([row]).split("\n")[0].split(";");
    expect(header).toContain("driver_cost");
    expect(header).not.toContain("cost");
  });

  it("время — в поясе станции, а не в UTC", () => {
    // 09:00 UTC в Братиславе — это 10:00.
    expect(renderSessionsCsv([row])).toContain("10:00");
  });

  it("кавычка в названии не ломает столбцы", () => {
    const csv = renderSessionsCsv([{ ...row, locationName: 'Станция "Центр"' }]);
    expect(csv.split("\n")[1].split(";")).toHaveLength(10);
  });

  it("ячейка-формула обезврежена", () => {
    const csv = renderSessionsCsv([{ ...row, operatorName: "=HYPERLINK(1)" }]);
    expect(csv).toContain("\"'=HYPERLINK(1)\"");
  });

  it("стоимости ещё нет — пустая ячейка, а не ноль", () => {
    const csv = renderSessionsCsv([{ ...row, driverCost: null }]);
    expect(csv.split("\n")[1]).toContain(';"";"EUR"');
  });

  it("пустая история — одна шапка", () => {
    expect(renderSessionsCsv([]).split("\n")).toHaveLength(1);
  });
});
