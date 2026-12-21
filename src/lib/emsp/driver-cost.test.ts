import { describe, expect, it } from "vitest";

import { driverCost, markupFor, markupRateOf } from "./driver-cost";

describe("markupFor", () => {
  it("складывает ставку за кВт·ч, за сеанс и процент от цены оператора", () => {
    expect(markupFor({ perKwh: 0.02, perSession: 0.5, percent: 10 }, 30, 12)).toBe(
      // 0,60 + 0,50 + 1,20
      2.3,
    );
  });

  it("пустая ставка — ноль, а не отказ: все три составляющие необязательны", () => {
    expect(markupFor({}, 30, 12)).toBe(0);
  });

  it("округляет до цента", () => {
    expect(markupFor({ percent: 18 }, 30, 9.99)).toBe(1.8);
  });
});

describe("driverCost", () => {
  it("деньги водителя — цена оператора плюс наценка", () => {
    expect(driverCost({ cpoTotal: 10, energyKwh: 30, markup: { percent: 18 } })).toEqual({
      cpoTotal: 10,
      markupTotal: 1.8,
      total: 11.8,
    });
  });

  it("считает наценку по настоящему объёму, а не по ориентиру", () => {
    const got = driverCost({ cpoTotal: 16, energyKwh: 40, markup: { perKwh: 0.05 } });
    // 40 кВт·ч × 0,05 = 2,00; за ориентировочные 30 вышло бы 1,50.
    expect(got?.markupTotal).toBe(2);
  });

  it("ставка неизвестна — null, а не цена оператора", () => {
    expect(driverCost({ cpoTotal: 10, energyKwh: 30, markup: null })).toBeNull();
  });

  it("ноль наценки — это цена, и она отличается от неизвестной ставки", () => {
    expect(driverCost({ cpoTotal: 10, energyKwh: 30, markup: { percent: 0 } })).toEqual({
      cpoTotal: 10,
      markupTotal: 0,
      total: 10,
    });
  });
});

describe("markupRateOf", () => {
  it("читает ставку из снимка расчёта", () => {
    expect(markupRateOf({ markup: { percent: 18, perKwh: 0.01 } })).toEqual({
      percent: 18,
      perKwh: 0.01,
    });
  });

  it("снимок старой формы ставки не помнит — null, а не ноль", () => {
    expect(markupRateOf({ markupTotal: 1.8, total: 11.8 })).toBeNull();
  });

  it("мусор вместо снимка — null", () => {
    expect(markupRateOf(null)).toBeNull();
    expect(markupRateOf("18%")).toBeNull();
    expect(markupRateOf({ markup: "18%" })).toBeNull();
    expect(markupRateOf({ markup: { percent: "много" } })).toBeNull();
  });

  it("частичная ставка — тоже ставка: экономист вправе задать только процент", () => {
    expect(markupRateOf({ markup: { percent: 18 } })).toEqual({ percent: 18 });
  });

  it("ставка из одних нулей — это ставка, а не её отсутствие", () => {
    expect(markupRateOf({ markup: { percent: 0, perKwh: 0, perSession: 0 } })).toEqual({
      percent: 0,
      perKwh: 0,
      perSession: 0,
    });
  });
});
