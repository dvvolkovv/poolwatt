/**
 * Номенклатура продукта, по которой программа лояльности формирует кэшбэк
 * (решение владельца 2026-12-19).
 *
 * Список в коде, а не таблица: продукт, которого никто не продаёт, не может
 * иметь ставки, а пустой реестр номенклатур — обещание без предмета. Новый
 * продукт — новая строка здесь, миграция не нужна.
 */

export const CASHBACK_NOMENCLATURE = [
  /** Зарядка автомобиля на станции. */
  "CHARGING",
  /** Пауэрбанк. */
  "POWERBANK",
  /** кВт·ч, купленные на бирже. */
  "ENERGY",
  /** Бронь места. */
  "BOOKING",
] as const;

export type CashbackNomenclature = (typeof CASHBACK_NOMENCLATURE)[number];

export function isNomenclature(value: string): value is CashbackNomenclature {
  return (CASHBACK_NOMENCLATURE as readonly string[]).includes(value);
}
