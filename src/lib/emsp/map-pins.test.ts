import { describe, expect, it } from "vitest";
import { pinStateOf } from "./map-pins";

const station = {
  evseCount: 2,
  availableCount: 1,
  hasTariff: true,
  freshness: { known: true, ageMs: 0, ageMinutes: 0, stale: false },
};

describe("pinStateOf", () => {
  it("есть свободный разъём — свободна", () => {
    expect(pinStateOf(station)).toBe("FREE");
  });

  it("свободных нет, но точки есть — занята", () => {
    expect(pinStateOf({ ...station, availableCount: 0 })).toBe("BUSY");
  });

  it("точек нет вовсе — недоступна", () => {
    expect(pinStateOf({ ...station, evseCount: 0, availableCount: 0 })).toBe("UNAVAILABLE");
  });

  it("цена неизвестна — это отдельный пин, важнее занятости", () => {
    expect(pinStateOf({ ...station, hasTariff: false })).toBe("PRICE_UNKNOWN");
  });

  it("статуса не было вовсе — недоступна, а не свободна", () => {
    expect(
      pinStateOf({
        ...station,
        freshness: { known: false, ageMs: null, ageMinutes: null, stale: true },
      }),
    ).toBe("UNAVAILABLE");
  });

  it("устаревший статус свободы не отменяет: данные последние, какие есть", () => {
    expect(
      pinStateOf({
        ...station,
        freshness: { known: true, ageMs: 600_000, ageMinutes: 10, stale: true },
      }),
    ).toBe("FREE");
  });
});
