// Проход, который держит карту тёплой — ТЗ §27.
//
// Раз в минуту берёт один прямоугольник из реестра горячих (`hot-tiles.ts`) —
// самый залежавшийся — и обновляет его кэш Overpass. Один, а не все: зеркала
// Overpass общие и бесплатные, и выгребать их пачкой каждую минуту значит
// получить бан на всех. Один в минуту — это шестьдесят плиток в час, то есть
// весь реестр за три с небольшим часа.

import {
  bboxCacheAge,
  warmBBox,
  type BBox,
} from "@/lib/overpass-chargers";
import { pickTileToWarm, readHotTiles } from "./hot-tiles";

export type WarmResult = { warmed: BBox | null; stations: number };

export async function warmHotTiles(): Promise<WarmResult> {
  const tiles = await readHotTiles();
  if (tiles.length === 0) return { warmed: null, stations: 0 };

  const withAge = await Promise.all(
    tiles.map(async (bbox) => ({ bbox, cacheAgeMs: await bboxCacheAge(bbox) })),
  );
  const pick = pickTileToWarm(withAge);
  if (!pick) return { warmed: null, stations: 0 };

  const stations = await warmBBox(pick);
  return { warmed: pick, stations };
}
