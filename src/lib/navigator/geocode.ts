// Куда едем — §32.1. Название места превращается в координаты.
//
// Nominatim (OpenStreetMap): без ключа и без счёта, из той же семьи, что
// Overpass, которым мы уже берём чужие зарядки. Его правила требуют двух
// вещей — узнаваемый `User-Agent` и не больше запроса в секунду, — и то и
// другое здесь соблюдено: запрос делается только когда водитель нажал
// «найти», по одному на нажатие.
//
// Координаты можно ввести и прямо: кто-то приедет с ними из другого
// приложения, и просить его искать место по названию было бы грубо.

import { type Centre } from "./areas";

const BASE_URL = process.env.NOMINATIM_URL ?? "https://nominatim.openstreetmap.org/search";
const USER_AGENT =
  process.env.NOMINATIM_USER_AGENT ?? "Poolwatt/1.0 (https://poolwatt.com)";

export interface Place extends Centre {
  label: string;
}

export function parsePlaces(payload: unknown): Place[] {
  if (!Array.isArray(payload)) return [];
  const out: Place[] = [];
  for (const row of payload) {
    const item = row as { lat?: unknown; lon?: unknown; display_name?: unknown };
    const lat = Number(item.lat);
    const lng = Number(item.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
    if (typeof item.display_name !== "string" || item.display_name === "") continue;
    out.push({ lat, lng, label: item.display_name });
  }
  return out;
}

/** «48.15, 17.11» и «48.15 17.11» — то, что человек вставит из другой карты. */
export function parseCoordinates(text: string): Centre | null {
  const match = text.trim().match(/^(-?\d{1,2}(?:\.\d+)?)\s*[, ]\s*(-?\d{1,3}(?:\.\d+)?)$/);
  if (!match) return null;
  const lat = Number(match[1]);
  const lng = Number(match[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  return { lat, lng };
}

export type PlaceFetcher = (query: string) => Promise<unknown>;

const fetchFromNominatim: PlaceFetcher = async (query) => {
  const url = new URL(BASE_URL);
  url.searchParams.set("q", query);
  url.searchParams.set("format", "jsonv2");
  url.searchParams.set("limit", "5");
  const answer = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, "Accept-Language": "en" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!answer.ok) throw new Error(`nominatim answered ${answer.status}`);
  return answer.json();
};

/**
 * Найти место. Сначала читается как координаты, потом спрашивается у
 * Nominatim; пустой ответ — это пустой список, а не ошибка.
 */
export async function findPlaces(
  query: string,
  fetchPlaces: PlaceFetcher = fetchFromNominatim,
): Promise<Place[]> {
  const trimmed = query.trim();
  if (trimmed === "") return [];

  const direct = parseCoordinates(trimmed);
  if (direct) return [{ ...direct, label: `${direct.lat}, ${direct.lng}` }];

  try {
    return parsePlaces(await fetchPlaces(trimmed));
  } catch {
    return [];
  }
}
