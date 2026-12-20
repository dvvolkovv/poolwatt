/**
 * Подпись плашки счётчика на карте чужих станций — экран 1 единого ТЗ.
 *
 * Требование ТЗ к интерфейсу: «статусы разъёмов обновляются не реже раза в 60
 * секунд; при потере связи — последние данные с меткой „обновлено N мин
 * назад“». Карта при отказе запроса нарочно оставляет прежние пины — пустая
 * карта хуже вчерашней, — но без этой метки водитель видит вчерашние станции
 * как сегодняшние и едет к той, которую оператор снял час назад.
 *
 * Порог и расчёт возраста общие с карточкой станции (`freshnessOf`): «свежо»
 * на двух экранах должно значить одно и то же, иначе одна и та же точка
 * выглядит свежей на карте и устаревшей в карточке.
 *
 * «Данных не было вовсе» и «данные устарели» различаются: пока ни один ответ
 * не пришёл, пишется число найденных (то есть ноль), а не возраст, которого
 * нет.
 */

import { freshnessOf } from "@/lib/emsp/freshness";

export type MapCountLabels = {
  loading: string;
  found: string;
  /** Строка с подстановкой `{minutes}` — словарная `appRoaming.updatedAgo`. */
  updatedAgo: string;
};

export function mapCountLabel(input: {
  loading: boolean;
  count: number;
  lastOkAt: Date | null;
  now: Date;
  labels: MapCountLabels;
}): string {
  const { loading, count, lastOkAt, now, labels } = input;
  if (loading) return labels.loading;

  if (lastOkAt) {
    const age = freshnessOf(lastOkAt, now);
    if (age.stale && age.ageMinutes !== null) {
      return labels.updatedAgo.replace("{minutes}", String(age.ageMinutes));
    }
  }

  return `${count} ${labels.found}`;
}
