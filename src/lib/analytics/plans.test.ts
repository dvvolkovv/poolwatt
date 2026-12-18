import { describe, expect, it } from "vitest";

import { FeatureClosedError } from "@/lib/exchange/gates";

import {
  ANALYTICS_PLANS,
  analyticsPlan,
  assertAnalyticsBillingOpen,
  analyticsBillingOpen,
  planPrice,
  type AnalyticsPlanKey,
} from "./plans";

describe("тарифы аналитики", () => {
  it("три плана, и у каждого пределы растут, а не прыгают", () => {
    const keys = ANALYTICS_PLANS.map((p) => p.key);
    expect(keys).toEqual(["explorer", "pro", "enterprise"]);
    for (let i = 1; i < ANALYTICS_PLANS.length; i += 1) {
      const prev = ANALYTICS_PLANS[i - 1];
      const next = ANALYTICS_PLANS[i];
      expect(next.historyDays).toBeGreaterThanOrEqual(prev.historyDays);
      expect(next.dailyRequests).toBeGreaterThan(prev.dailyRequests);
    }
  });

  it("пробный план не отдаёт файлом и не разрезает по типам", () => {
    const explorer = analyticsPlan("explorer");
    expect(explorer.csv).toBe(false);
    expect(explorer.breakdown).toBe(false);
    expect(analyticsPlan("pro").csv).toBe(true);
    expect(analyticsPlan("pro").breakdown).toBe(true);
  });

  it("чужое имя плана — это отказ, а не молчаливый пробный", () => {
    expect(() => analyticsPlan("golden" as AnalyticsPlanKey)).toThrow();
  });
});

describe("гейт оплаты подписки", () => {
  const full = {
    ANALYTICS_BILLING: "open",
    PAYMENT_PROVIDER: "someone",
    ANALYTICS_PRICE_PRO: "199",
  };

  it("закрыт по умолчанию: эквайринга нет", () => {
    expect(analyticsBillingOpen({})).toBe(false);
  });

  it("не открывается одним словом в переменной — нужен и провайдер", () => {
    expect(analyticsBillingOpen({ ANALYTICS_BILLING: "open" })).toBe(false);
    expect(analyticsBillingOpen({ PAYMENT_PROVIDER: "someone" })).toBe(false);
  });

  it("открывается, когда владелец назвал провайдера", () => {
    expect(analyticsBillingOpen(full)).toBe(true);
  });

  it("отказывает, а не делает вид, что подписку оплатили", () => {
    expect(() => assertAnalyticsBillingOpen({})).toThrow(FeatureClosedError);
  });
});

describe("цена плана", () => {
  it("пока гейт закрыт — цены нет ни у одного плана", () => {
    for (const plan of ANALYTICS_PLANS) {
      expect(planPrice(plan.key, {})).toBeNull();
    }
  });

  it("с закрытым гейтом цена не берётся даже из переменной", () => {
    // Иначе число на витрине обещало бы покупку, которой нет.
    expect(planPrice("pro", { ANALYTICS_PRICE_PRO: "199" })).toBeNull();
  });

  it("при открытом гейте цена берётся из переменной владельца", () => {
    const env = {
      ANALYTICS_BILLING: "open",
      PAYMENT_PROVIDER: "someone",
      ANALYTICS_PRICE_PRO: "199",
    };
    expect(planPrice("pro", env)).toEqual({ amount: 199, currency: "EUR" });
    // План, цену которому владелец не назвал, цены не получает.
    expect(planPrice("enterprise", env)).toBeNull();
  });

  it("мусор вместо числа ценой не становится", () => {
    const env = {
      ANALYTICS_BILLING: "open",
      PAYMENT_PROVIDER: "someone",
      ANALYTICS_PRICE_PRO: "дорого",
    };
    expect(planPrice("pro", env)).toBeNull();
  });
});
