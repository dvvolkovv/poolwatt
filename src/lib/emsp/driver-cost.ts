// Одна правда о деньгах сеанса — этап 1 единого ТЗ, раздел «Тарифы, расчёт
// цены, предавторизация».
//
// Деньги водителя = цена оператора + наценка Poolwatt, в валюте сеанса. Это
// единственное число, которое сравнивают с удержанием и показывают водителю;
// цена оператора живёт отдельно и только там, где она и есть предмет
// разговора (итог CPO и строки разбивки движка).

import { roundMoney } from "@/lib/exchange/precision";

/**
 * Ставка наценки Poolwatt: за кВт·ч, за сеанс и процентом от цены оператора.
 * Все три необязательны — экономист вправе задать только одну.
 */
export type MarkupRate = {
  perKwh?: number;
  perSession?: number;
  percent?: number;
};

/** Наценка в деньгах: за кВт·ч + за сеанс + процент от цены оператора. */
export function markupFor(rate: MarkupRate, kwh: number, cpoTotal: number): number {
  const perKwh = (rate.perKwh ?? 0) * kwh;
  const perSession = rate.perSession ?? 0;
  const percent = (cpoTotal * (rate.percent ?? 0)) / 100;
  return roundMoney(perKwh + perSession + percent);
}

export type DriverCost = {
  cpoTotal: number;
  markupTotal: number;
  total: number;
};

/**
 * Деньги водителя. `null` — ставка наценки неизвестна, и мы её не выдумываем:
 * ноль наценки — это цена, и поставить её за владельца программа не вправе.
 */
export function driverCost(input: {
  cpoTotal: number;
  energyKwh: number;
  markup: MarkupRate | null;
}): DriverCost | null {
  if (input.markup === null) return null;
  const cpoTotal = roundMoney(input.cpoTotal);
  const markupTotal = markupFor(input.markup, input.energyKwh, cpoTotal);
  return { cpoTotal, markupTotal, total: roundMoney(cpoTotal + markupTotal) };
}

const RATE_KEYS = ["perKwh", "perSession", "percent"] as const;

/**
 * Ставка из снимка расчёта в строке сеанса. `null` — снимок её не помнит
 * (старая форма снимка) или помнит не числом: и то и другое значит «ставка
 * неизвестна», а не «ставка ноль».
 */
export function markupRateOf(quote: unknown): MarkupRate | null {
  if (typeof quote !== "object" || quote === null) return null;
  const raw = (quote as { markup?: unknown }).markup;
  if (typeof raw !== "object" || raw === null) return null;

  const rate: MarkupRate = {};
  for (const key of RATE_KEYS) {
    const value = (raw as Record<string, unknown>)[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== "number" || !Number.isFinite(value)) return null;
    rate[key] = value;
  }
  // Объект без единой ставки ставкой не является: пустой `markup` в снимке
  // — такая же потеря, как его отсутствие.
  if (Object.keys(rate).length === 0) return null;
  return rate;
}
