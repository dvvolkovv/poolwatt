// Ряды, которые и покупаются подпиской (этап 5, часть «в» единого ТЗ).
//
// Открытая карта энергии даёт срез за период и профиль суток. Подписка даёт
// сверх этого ряд **по суткам** — чтобы видеть, как сеть менялась, — и разрез
// выработки по типу источника. Всё остальное то же самое и намеренно: продукт
// продаёт глубину и разрезы, а не вторую правду о тех же киловатт-часах.
//
// Глубину назначает план, а не просьба клиента: иначе предел «365 суток»
// обходился бы параметром в адресе.

import {
  readEnergyAnalytics,
  type EnergyAnalytics,
} from "@/lib/landing/energy-analytics";

const DAY_MS = 24 * 3_600_000;

export interface SeriesArgs {
  /** Сколько суток просит клиент. */
  days: number;
  /** Разрешает ли план разрез по типу источника. */
  breakdown: boolean;
  /** Предел плана по глубине истории. */
  maxDays?: number;
  now?: Date;
}

/** Начало суток в UTC — та же сетка, что у карты энергии. */
function dayStart(at: Date): Date {
  const day = new Date(at);
  day.setUTCHours(0, 0, 0, 0);
  return day;
}

/**
 * Ряды подписчика. Окно — целые сутки, кончая сегодняшними: ряд, у которого
 * первый день половинный, на графике врёт, а подписчик строит графики.
 */
export async function readEnergySeries(args: SeriesArgs): Promise<EnergyAnalytics> {
  const now = args.now ?? new Date();
  const asked = Math.trunc(args.days);
  const limit = args.maxDays ?? asked;
  const days = Math.max(1, Math.min(Number.isFinite(asked) ? asked : 1, limit));
  const from = new Date(dayStart(now).getTime() - (days - 1) * DAY_MS);

  return readEnergyAnalytics(days, now, undefined, {
    from,
    daily: true,
    kinds: args.breakdown,
  });
}
