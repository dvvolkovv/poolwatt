/**
 * Наценка Poolwatt поверх цены оператора — по стране, зоне, сети CPO, роду
 * станции и уровню цены.
 *
 * Размер назвал владелец 2026-12-19: **базовая ставка 18 %**, с возможностью
 * корректировать её по локациям и по ценам — оптовым, розничным. Базовое
 * правило лежит в таблице `MarkupRule` (миграция `20261219230000`), поправки
 * заводят экономисты на `/admin/markup`. Программист ставки не придумывает:
 * здесь только чтение таблицы и выбор правила.
 *
 * Пустая таблица по-прежнему означает `null` — отказ `MarkupNotSetError`, а не
 * ноль. Сняв все правила, экономист выключает расчёт; продавать чужую энергию
 * даром по недосмотру программа не станет.
 */

import { prisma } from "@/lib/prisma";

import type { Markup } from "./quote";
import { pickMarkupRule } from "./markup-rule";
import { readActiveRules } from "./markup-service";

type Db = typeof prisma;

export type MarkupLookup = {
  country?: string | null;
  zoneCode?: string | null;
  operatorId?: string | null;
  stationKind?: string | null;
  /** Цена оператора за кВт·ч: по ней работают правила «опт или розница». */
  cpoPricePerKwh?: number | null;
};

export async function resolveMarkup(
  context: MarkupLookup,
  at: Date = new Date(),
  db: Db = prisma,
): Promise<Markup | null> {
  const rules = await readActiveRules(at, db);
  const rule = pickMarkupRule(rules, {
    countryCode: context.country ?? null,
    zoneCode: context.zoneCode ?? null,
    operatorKey: context.operatorId ?? null,
    stationKind: context.stationKind ?? null,
    cpoPricePerKwh: context.cpoPricePerKwh ?? null,
  });
  if (!rule) return null;

  return { percent: rule.percent, perKwh: rule.perKwh, perSession: rule.perSession };
}
