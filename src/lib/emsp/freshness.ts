/**
 * Возраст статуса разъёма — требование ТЗ к интерфейсу: «статусы разъёмов
 * обновляются не реже раза в 60 секунд; при потере связи — последние данные с
 * меткой "обновлено N мин назад"».
 *
 * Две вещи, ради которых это отдельная функция, а не выражение в разметке.
 * Первое: «статуса не было вовсе» и «статус нулевого возраста» — разные
 * ответы, и экран обязан их различать, иначе точка, о которой хаб не сказал
 * ничего, выглядит свежей. Второе: часы телефона и часы хаба расходятся, и
 * время «из будущего» бывает обычным делом; считать такой возраст
 * отрицательным значило бы писать «обновлено -2 мин назад».
 */

/** Порог ТЗ: статус старше минуты показывается с меткой возраста. */
export const STATUS_MAX_AGE_MS = 60_000;

export type Freshness = {
  /** Говорил ли источник о статусе вообще. */
  known: boolean;
  ageMs: number | null;
  ageMinutes: number | null;
  /** Показывать метку «обновлено N мин назад». */
  stale: boolean;
};

export function freshnessOf(statusAt: Date | null | undefined, now: Date): Freshness {
  if (!statusAt) {
    return { known: false, ageMs: null, ageMinutes: null, stale: true };
  }
  const ageMs = Math.max(0, now.getTime() - statusAt.getTime());
  return {
    known: true,
    ageMs,
    ageMinutes: Math.floor(ageMs / 60_000),
    stale: ageMs > STATUS_MAX_AGE_MS,
  };
}
