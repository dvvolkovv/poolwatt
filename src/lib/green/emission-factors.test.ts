import { describe, expect, it } from "vitest";

import { EMISSION_FACTORS, savedCo2 } from "./emission-factors";

describe("сэкономленный CO₂ (§30, US-27)", () => {
  it("считает килограммы по коэффициенту страны", () => {
    // 1000 кВт·ч в Словакии при 103 г/кВт·ч — 103 кг.
    expect(savedCo2("SK", 1000)?.kg).toBeCloseTo(103, 2);
  });

  it("страна читается без оглядки на регистр и пробелы", () => {
    expect(savedCo2(" sk ", 1000)?.kg).toBeCloseTo(103, 2);
  });

  // Главное правило блока: коэффициент не выдумывается. Для страны без
  // публикации ответ — «нет коэффициента», а не чужое число.
  it("для страны без опубликованного коэффициента отвечает null", () => {
    expect(savedCo2("ZZ", 1000)).toBeNull();
    expect(savedCo2("FR", 1000)).toBeNull();
  });

  it("нулевая и отрицательная выработка дают ноль, а не отрицательный выброс", () => {
    expect(savedCo2("SK", 0)?.kg).toBe(0);
    expect(savedCo2("SK", -5)?.kg).toBe(0);
  });

  it("у каждого коэффициента есть источник и дата публикации", () => {
    for (const [country, factor] of Object.entries(EMISSION_FACTORS)) {
      expect(factor.gramsPerKwh, country).toBeGreaterThan(0);
      expect(factor.gramsPerKwh, country).toBeLessThan(1500);
      expect(factor.source.trim().length, country).toBeGreaterThan(3);
      expect(factor.publishedAt, country).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(Number.isNaN(Date.parse(factor.publishedAt)), country).toBe(false);
    }
  });

  it("цифра приходит вместе с источником и датой, а не отдельно", () => {
    const saved = savedCo2("UA", 500);
    expect(saved).toMatchObject({ gramsPerKwh: 302, source: "НЕК «Укренерго»" });
    expect(saved?.publishedAt).toBe("2024-06-28");
  });
});
