/**
 * Набор фильтров карты чужих станций — экран 2 ТЗ («Тип разъёма, мощность,
 * только свободные, сеть CPO, оплата в PLWT»).
 *
 * Набор живёт в адресе страницы, как на карте своих пунктов (`map-filters.ts`):
 * найденный вид — это ссылка, которую можно сохранить и отправить. Отсюда и
 * чистота этого файла: ни базы, ни запроса, только разбор и сборка.
 *
 * Два решения, которые стоит назвать. Первое: незнакомый стандарт разъёма
 * отбрасывается молча, а не превращает набор в отказ — ссылка из будущей
 * версии приложения должна открыть карту, а не страницу ошибки. Второе:
 * перевёрнутая вилка мощности («от 150 до 50») меняется местами, а не
 * отбрасывается: человек ошибся порядком, а не намерением, и пустая карта
 * была бы ему непонятным ответом.
 */

import { PLUG_STANDARDS } from "./oicp/plugs";

export type DriverFilters = {
  standards: string[];
  powerMin: number | null;
  powerMax: number | null;
  availableOnly: boolean;
  operators: string[];
  /** Только станции, где зарядку можно оплатить в PLWT. */
  payPlwt: boolean;
};

export const DRIVER_STANDARDS = PLUG_STANDARDS;

const list = (raw: string | null): string[] =>
  (raw ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);

function positive(raw: string | null): number | null {
  if (raw === null || raw.trim() === "") return null;
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : null;
}

export function parseDriverFilters(params: URLSearchParams): DriverFilters {
  const standards = [
    ...new Set(list(params.get("connector")).map((x) => x.toUpperCase())),
  ].filter((x) => DRIVER_STANDARDS.includes(x));

  let powerMin = positive(params.get("powerMin"));
  let powerMax = positive(params.get("powerMax"));
  if (powerMin !== null && powerMax !== null && powerMin > powerMax) {
    [powerMin, powerMax] = [powerMax, powerMin];
  }

  return {
    standards,
    powerMin,
    powerMax,
    availableOnly: params.get("free") === "1",
    operators: [...new Set(list(params.get("operator")))],
    payPlwt: params.get("plwt") === "1",
  };
}

export function toQuery(filters: DriverFilters): string {
  const params = new URLSearchParams();
  if (filters.standards.length) params.set("connector", filters.standards.join(","));
  if (filters.powerMin !== null) params.set("powerMin", String(filters.powerMin));
  if (filters.powerMax !== null) params.set("powerMax", String(filters.powerMax));
  if (filters.availableOnly) params.set("free", "1");
  if (filters.operators.length) params.set("operator", filters.operators.join(","));
  if (filters.payPlwt) params.set("plwt", "1");
  return params.toString();
}

/** Сколько условий включено — цифра на кнопке фильтров. */
export function activeFilterCount(filters: DriverFilters): number {
  let count = 0;
  if (filters.standards.length) count += 1;
  // Вилка мощности — одно условие, из скольких бы концов она ни состояла.
  if (filters.powerMin !== null || filters.powerMax !== null) count += 1;
  if (filters.availableOnly) count += 1;
  if (filters.operators.length) count += 1;
  if (filters.payPlwt) count += 1;
  return count;
}
