// Расчёт до старта — этап 1 единого ТЗ: «Узнать цену до старта» (история 2)
// и «Предавторизация: ориентир × коэффициент».

import { describe, it, expect } from "vitest";
import {
  buildQuote,
  isQuoteExpired,
  MarkupNotSetError,
  PREAUTH_FACTOR,
  DEFAULT_TARGET_KWH,
} from "./quote";
import { markupFor, markupRateOf } from "./driver-cost";
import type { CpoTariff } from "./tariff";
import { TariffUnknownError } from "./tariff";

const tariff: CpoTariff = {
  id: "t",
  currency: "EUR",
  timeZone: "Europe/Bratislava",
  elements: [{ priceComponents: [{ type: "ENERGY", price: 0.4 }] }],
};
const now = new Date("2026-12-19T12:00:00Z");

describe("buildQuote — ориентир", () => {
  it("считает из целевого объёма и мощности", () => {
    const quote = buildQuote({
      tariff,
      targetKwh: 30,
      powerKw: 60,
      now,
      markup: { perKwh: 0.05 },
    });
    expect(quote.estimateKwh).toBe(30);
    expect(quote.durationKnown).toBe(true);
    // 30 кВт·ч при 60 кВт — полчаса
    expect(quote.estimateDurationSec).toBe(1800);
    // CPO: 30 × 0,40 = 12,00; наценка 30 × 0,05 = 1,50
    expect(quote.cpoTotal).toBe(12);
    expect(quote.markupTotal).toBe(1.5);
    expect(quote.total).toBe(13.5);
    // холд 13,50 × 1,3 = 17,55
    expect(quote.holdAmount).toBe(17.55);
    expect(quote.currency).toBe("EUR");
    expect(quote.eurTotal).toBe(13.5);
    expect(quote.eurUnavailableReason).toBeNull();
    expect(quote.expiresAt.getTime() - now.getTime()).toBe(120_000);
  });

  it("без мощности время в ориентир не идёт, и это видно", () => {
    const quote = buildQuote({ tariff, targetKwh: 30, now, markup: { perKwh: 0 } });
    expect(quote.durationKnown).toBe(false);
    expect(quote.estimateDurationSec).toBe(0);
    expect(quote.total).toBe(12);
  });

  it("целевой объём по умолчанию — 30 кВт·ч", () => {
    const quote = buildQuote({ tariff, powerKw: 22, now, markup: { perSession: 0.3 } });
    expect(quote.estimateKwh).toBe(DEFAULT_TARGET_KWH);
    expect(DEFAULT_TARGET_KWH).toBe(30);
  });

  it("время в ориентире оплачивается по тарифу со временем", () => {
    const withTime: CpoTariff = {
      ...tariff,
      elements: [
        {
          priceComponents: [
            { type: "ENERGY", price: 0.3 },
            { type: "TIME", price: 6 },
          ],
        },
      ],
    };
    const quote = buildQuote({
      tariff: withTime,
      targetKwh: 20,
      powerKw: 40,
      now,
      markup: { perKwh: 0 },
    });
    // энергия 20 × 0,30 = 6,00; время 0,5 ч × 6 = 3,00
    expect(quote.cpoTotal).toBe(9);
  });
});

describe("buildQuote — наценка Poolwatt", () => {
  it("процентом и за сеанс", () => {
    const quote = buildQuote({
      tariff,
      targetKwh: 10,
      powerKw: 22,
      now,
      markup: { percent: 10, perSession: 0.5 },
    });
    // CPO 4,00; наценка 0,40 + 0,50 = 0,90
    expect(quote.markupTotal).toBe(0.9);
    expect(quote.total).toBe(4.9);
  });

  it("ненастроенная наценка — отказ, а не ноль", () => {
    expect(() =>
      buildQuote({ tariff, targetKwh: 10, powerKw: 22, now, markup: null }),
    ).toThrow(MarkupNotSetError);
  });

  it("нулевая наценка — это настройка, и она работает", () => {
    const quote = buildQuote({
      tariff,
      targetKwh: 10,
      powerKw: 22,
      now,
      markup: { perKwh: 0 },
    });
    expect(quote.markupTotal).toBe(0);
    expect(quote.total).toBe(4);
  });

  it("снимок помнит саму ставку, а не только наценку с ориентира", () => {
    const quote = buildQuote({
      tariff,
      targetKwh: 10,
      powerKw: 22,
      now,
      markup: { percent: 10, perSession: 0.5 },
    });
    // Без ставки в снимке пересчитать наценку по настоящему объёму нечем:
    // ход зарядки, итоговая запись и чек берут её отсюда все трое.
    expect(quote.markup).toEqual({ percent: 10, perSession: 0.5 });
    expect(markupRateOf(quote)).toEqual({ percent: 10, perSession: 0.5 });
  });

  it("наценка с ориентира — та же ставка тем же счётчиком", () => {
    const quote = buildQuote({
      tariff,
      targetKwh: 10,
      powerKw: 22,
      now,
      markup: { percent: 10, perSession: 0.5 },
    });
    expect(quote.markupTotal).toBe(markupFor(quote.markup, 10, quote.cpoTotal));
  });
});

describe("buildQuote — предавторизация", () => {
  it("коэффициент по умолчанию — 1,3, округление вверх", () => {
    expect(PREAUTH_FACTOR).toBe(1.3);
    const quote = buildQuote({
      tariff,
      targetKwh: 7,
      powerKw: 22,
      now,
      markup: { perKwh: 0 },
    });
    // 7 × 0,40 = 2,80; 2,80 × 1,3 = 3,64
    expect(quote.holdAmount).toBe(3.64);
  });

  it("зажим по минимуму и максимуму страны", () => {
    const small = buildQuote({
      tariff,
      targetKwh: 5,
      powerKw: 22,
      now,
      markup: { perKwh: 0 },
      holdLimits: { minAmount: 10, maxAmount: 50 },
    });
    expect(small.total).toBe(2);
    expect(small.holdAmount).toBe(10);

    const big = buildQuote({
      tariff,
      targetKwh: 100,
      powerKw: 150,
      now,
      markup: { perKwh: 0 },
      holdLimits: { minAmount: 10, maxAmount: 50 },
    });
    // 100 × 0,40 = 40,00; 40 × 1,3 = 52,00 → потолок 50,00, и он всё ещё
    // выше самого итога, так что зажим честный
    expect(big.total).toBe(40);
    expect(big.holdAmount).toBe(50);
  });

  it("холд никогда не меньше итога, даже если максимум страны ниже", () => {
    const quote = buildQuote({
      tariff,
      targetKwh: 100,
      powerKw: 150,
      now,
      markup: { perKwh: 0 },
      holdLimits: { maxAmount: 10 },
    });
    // 100 × 0,40 = 40,00 — потолок 10 € покрыл бы четверть сеанса
    expect(quote.total).toBe(40);
    expect(quote.holdAmount).toBe(40);
    expect(quote.holdCappedByLimit).toBe(true);
  });
});

describe("buildQuote — валюта и срок", () => {
  it("тариф не в EUR: сумма своя, EUR-эквивалента нет", () => {
    const czk: CpoTariff = { ...tariff, currency: "CZK" };
    const quote = buildQuote({
      tariff: czk,
      targetKwh: 10,
      powerKw: 22,
      now,
      markup: { perKwh: 0 },
    });
    expect(quote.currency).toBe("CZK");
    expect(quote.eurTotal).toBeNull();
    expect(quote.eurUnavailableReason).toBe("FX_RATE_UNKNOWN");
  });

  it("расчёт протухает через 120 секунд", () => {
    const quote = buildQuote({
      tariff,
      targetKwh: 10,
      powerKw: 22,
      now,
      markup: { perKwh: 0 },
    });
    expect(isQuoteExpired(quote, new Date(now.getTime() + 119_000))).toBe(false);
    expect(isQuoteExpired(quote, new Date(now.getTime() + 121_000))).toBe(true);
  });

  it("без тарифа расчёта нет вовсе", () => {
    expect(() =>
      buildQuote({
        tariff: { ...tariff, elements: [] },
        targetKwh: 10,
        powerKw: 22,
        now,
        markup: { perKwh: 0 },
      }),
    ).toThrow(TariffUnknownError);
  });

  it("разбивка CPO остаётся в расчёте — водителю показывают составляющие", () => {
    const quote = buildQuote({
      tariff,
      targetKwh: 10,
      powerKw: 22,
      now,
      markup: { perKwh: 0.02 },
    });
    expect(quote.breakdown.lines[0].type).toBe("ENERGY");
    expect(quote.breakdown.cpoTotal).toBe(4);
  });
});
