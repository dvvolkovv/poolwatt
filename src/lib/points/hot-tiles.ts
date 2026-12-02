// Реестр «горячих» прямоугольников карты — ТЗ §27.
//
// Владелец 2026-12-02: «посмотри, пожалуйста, чтобы это всё работало
// постоянно, чтобы он её мониторил … хотя бы один раз в минуту … или сделать
// так, чтобы он не создавал лишний трафик».
//
// Два требования противоречат друг другу, если мониторит телефон: опрос раз
// в минуту с телефона — это и трафик, и батарея. Поэтому мониторит сервер.
// Каждый запрос карты оставляет здесь свой прямоугольник, а проход воркера
// раз в минуту берёт самый залежавшийся из них и обновляет его кэш. Водитель
// при этом не тратит ни одного байта: к моменту, когда он откроет карту,
// ответ уже лежит на диске.
//
// Redis, а не база: реестр — это кто куда смотрел за последние сутки, и
// потеря его при перезапуске стоит одного холодного запроса.

import { redis } from "@/lib/redis";
import type { BBox } from "@/lib/overpass-chargers";

const KEY = "poolwatt:map:hot";

/** Сколько прямоугольников помним. Больше — греем то, на что никто не смотрит. */
export const MAX_TILES = 200;

/** Старше этого — кандидат на обновление. Станции не переезжают каждый час. */
export const WARM_AFTER_MS = 6 * 60 * 60 * 1000;

/**
 * Прямоугольник, огрублённый до сотой доли градуса — ровно так же, как это
 * делает ключ кэша Overpass. Иначе дрожание рамки на один метр плодило бы
 * тысячи почти одинаковых записей, и греть пришлось бы каждую.
 */
export function roundBBox(bbox: BBox): BBox {
  const r = (n: number) => Math.round(n * 100) / 100;
  return {
    south: r(bbox.south),
    west: r(bbox.west),
    north: r(bbox.north),
    east: r(bbox.east),
  };
}

export function tileMember(bbox: BBox): string {
  const b = roundBBox(bbox);
  return `${b.south},${b.west},${b.north},${b.east}`;
}

export function parseTileMember(member: string): BBox | null {
  const parts = member.split(",").map(Number);
  if (parts.length !== 4 || !parts.every(Number.isFinite)) return null;
  const [south, west, north, east] = parts;
  if (north <= south || east <= west) return null;
  return { south, west, north, east };
}

/**
 * Что греть следующим: самый давно не обновлявшийся из тех, что водители
 * смотрели. Возраст `null` значит «кэша нет вовсе» — такой идёт первым.
 *
 * Чистая функция: решение принимается здесь, а не внутри обращений к Redis и
 * файловой системе, потому что проверять надо именно его.
 */
export function pickTileToWarm(
  tiles: { bbox: BBox; cacheAgeMs: number | null }[],
  warmAfterMs = WARM_AFTER_MS,
): BBox | null {
  const stale = tiles.filter(
    (t) => t.cacheAgeMs === null || t.cacheAgeMs >= warmAfterMs,
  );
  if (stale.length === 0) return null;
  // Отсутствие кэша — бесконечный возраст: водитель на такой плитке ждёт
  // дольше всех.
  const age = (t: { cacheAgeMs: number | null }) =>
    t.cacheAgeMs === null ? Number.POSITIVE_INFINITY : t.cacheAgeMs;
  return stale.reduce((worst, t) => (age(t) > age(worst) ? t : worst)).bbox;
}

/** Запомнить, что на этот прямоугольник смотрели. Отказ Redis — не беда. */
export async function noteHotTile(bbox: BBox, now = Date.now()): Promise<void> {
  try {
    await redis.zadd(KEY, now, tileMember(bbox));
    // Оставляем только свежие по времени последнего взгляда.
    await redis.zremrangebyrank(KEY, 0, -(MAX_TILES + 1));
  } catch {
    // Реестр — ускоритель, а не условие работы карты.
  }
}

/** Прямоугольники, на которые смотрели, начиная с самых недавних. */
export async function readHotTiles(limit = MAX_TILES): Promise<BBox[]> {
  try {
    const members = await redis.zrevrange(KEY, 0, limit - 1);
    return members
      .map(parseTileMember)
      .filter((b): b is BBox => b !== null);
  } catch {
    return [];
  }
}
