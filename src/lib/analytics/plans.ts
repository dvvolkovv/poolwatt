// Тарифы продукта аналитики (этап 5, часть «в» единого ТЗ).
//
// Пределы плана — наши: глубина истории, обращений в сутки, форматы и
// разрезы. Цена — не наша: правило 5 запрещает подставлять себя на место
// внешнего мира, а назначенная нами цена подписки и платёж без эквайринга —
// ровно это. Поэтому цены в коде нет вовсе: её называет владелец переменной
// окружения, и только при открытом гейте `analyticsBillingOpen`. Пока гейт
// закрыт, витрина пишет словами, что цену назначает владелец, а подписка
// выдаётся оператором по заявке — как листинг.

import { FeatureClosedError, cryptoAcquiringOpen } from "@/lib/exchange/gates";

type Env = Record<string, string | undefined>;

export type AnalyticsPlanKey = "explorer" | "pro" | "enterprise";

export interface AnalyticsPlan {
  key: AnalyticsPlanKey;
  /** Насколько глубоко в прошлое пускает план, суток. */
  historyDays: number;
  /** Предел обращений к API в сутки. */
  dailyRequests: number;
  /** Отдаёт ли файлом (CSV). */
  csv: boolean;
  /** Разрез по типу источника. */
  breakdown: boolean;
}

/**
 * Три плана. `explorer` — то же, что видно на открытой карте, но через API:
 * он нужен, чтобы попробовать, а не чтобы заменить подписку.
 */
export const ANALYTICS_PLANS: AnalyticsPlan[] = [
  { key: "explorer", historyDays: 30, dailyRequests: 100, csv: false, breakdown: false },
  { key: "pro", historyDays: 365, dailyRequests: 2_000, csv: true, breakdown: true },
  { key: "enterprise", historyDays: 730, dailyRequests: 20_000, csv: true, breakdown: true },
];

export class AnalyticsPlanError extends Error {}

export function analyticsPlan(key: AnalyticsPlanKey): AnalyticsPlan {
  const plan = ANALYTICS_PLANS.find((p) => p.key === key);
  if (!plan) throw new AnalyticsPlanError(`unknown analytics plan: ${key}`);
  return plan;
}

export function isAnalyticsPlanKey(value: unknown): value is AnalyticsPlanKey {
  return ANALYTICS_PLANS.some((plan) => plan.key === value);
}

/**
 * Оплата подписки: нужен и выключатель владельца, и подключённый
 * криптоэквайринг — другой двери для денег у проекта нет (решение владельца
 * 2026-12-19). Закрыто означает, что подписка не покупается, а выдаётся
 * оператором по заявке; никогда не означает «аналитики нет».
 */
export function analyticsBillingOpen(env: Env = process.env): boolean {
  return env.ANALYTICS_BILLING === "open" && cryptoAcquiringOpen(env);
}

export function assertAnalyticsBillingOpen(env: Env = process.env): void {
  if (!analyticsBillingOpen(env)) {
    throw new FeatureClosedError(
      "Оплата подписки на аналитику ещё не подключена: нет эквайринга, и цену подписки назначает владелец",
    );
  }
}

export interface PlanPrice {
  amount: number;
  currency: string;
}

/**
 * Цена плана — только из переменной владельца и только при открытом гейте.
 * Число, показанное при закрытом гейте, обещало бы покупку, которой нет.
 */
export function planPrice(
  key: AnalyticsPlanKey,
  env: Env = process.env,
): PlanPrice | null {
  if (!analyticsBillingOpen(env)) return null;
  const raw = env[`ANALYTICS_PRICE_${key.toUpperCase()}`];
  if (!raw?.trim()) return null;
  const amount = Number(raw);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  return { amount, currency: env.ANALYTICS_PRICE_CURRENCY?.trim() || "EUR" };
}
