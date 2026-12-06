// Что терминал §6 показывает: какая зона, какой интервал поставки и какие
// интервалы стоят на лестнице «на день вперёд».
//
// Отдельный файл, потому что терминалов теперь два — на мониторе
// (`/exchange`) и в телефоне (`/app/exchange`), — и расходиться в том, какой
// интервал считается выбранным, им нельзя: ссылкой из одного открывают
// другой.

import { intervalStartFor, upcomingIntervals } from "./zone-service";

/** Зона из адреса, иначе первая в списке. Код в адресе пишет человек. */
export function pickZone<T extends { code: string }>(
  zones: readonly T[],
  code: string | undefined,
): T | null {
  if (zones.length === 0) return null;
  const wanted = code?.trim().toUpperCase();
  return zones.find((z) => z.code.toUpperCase() === wanted) ?? zones[0];
}

/**
 * Интервал поставки: из адреса, округлённый к началу своего интервала, а без
 * адреса (или с мусором в нём) — тот, который торгуется прямо сейчас.
 */
export function pickInterval(
  intervalMinutes: number,
  param: string | undefined,
  now: Date,
): Date {
  const parsed = param ? new Date(param) : null;
  const at = parsed && !Number.isNaN(parsed.getTime()) ? parsed : now;
  return intervalStartFor(at, intervalMinutes);
}

/**
 * Клетки лестницы: интервалы, на которые ещё можно подать заявку, начиная с
 * текущего. Выбранный интервал дописывается в конец, если он дальше: ссылкой
 * на завтрашний интервал делятся, и клетка обязана остаться видимой.
 */
export function ladderIntervals(
  now: Date,
  intervalMinutes: number,
  count: number,
  selected: Date,
): Date[] {
  const rows = upcomingIntervals(now, intervalMinutes, count);
  if (!rows.some((d) => d.getTime() === selected.getTime())) rows.push(selected);
  return rows;
}

/** Окно поставки одной строкой: «14:00–15:00Z». Время — UTC, как в книге. */
export function formatInterval(start: Date, intervalMinutes: number): string {
  const end = new Date(start.getTime() + intervalMinutes * 60 * 1000);
  return `${start.toISOString().slice(11, 16)}–${end.toISOString().slice(11, 16)}Z`;
}
