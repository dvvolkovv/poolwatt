/**
 * Каким пином станция рисуется на карте — «свободна, занята, недоступна, цена
 * неизвестна» из требований ТЗ к экрану 1.
 *
 * Два решения о старшинстве. Первое: **цена неизвестна важнее занятости.** На
 * станции без тарифа старт запрещён, и показать её зелёной значит позвать
 * водителя туда, где он ничего не получит. Второе: **статуса не было вовсе —
 * это «недоступна», а не «свободна».** Оператор, который ни разу не сказал о
 * розетке ничего, не обещал, что она свободна. А вот устаревший статус права
 * на зелёный пин не отнимает: это последние данные, какие есть, и рядом с ними
 * стоит метка возраста.
 */

import type { Freshness } from "./freshness";

export type PinState = "FREE" | "BUSY" | "UNAVAILABLE" | "PRICE_UNKNOWN";

export function pinStateOf(station: {
  evseCount: number;
  availableCount: number;
  hasTariff: boolean;
  freshness: Freshness;
}): PinState {
  if (!station.hasTariff) return "PRICE_UNKNOWN";
  if (!station.freshness.known) return "UNAVAILABLE";
  if (station.evseCount === 0) return "UNAVAILABLE";
  return station.availableCount > 0 ? "FREE" : "BUSY";
}
