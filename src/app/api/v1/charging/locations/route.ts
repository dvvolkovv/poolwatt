// GET /v1/charging/locations — станции в области карты (этап 1 единого ТЗ,
// экран 1). Ничего не меняет.
//
// Прямоугольник обязателен и проверяется строго: запрос без него отдал бы весь
// каталог (до миллиона точек по нефункциональным требованиям) на мобильную
// сеть. Мусор в прямоугольнике — отказ, а не «покажем всё»: молчаливая замена
// неразобранного условия на «без условия» и есть самый дорогой способ отдать
// миллион строк.
import type { NextRequest } from "next/server";
import { fail, ok, sessionUser, unauthorized } from "@/lib/exchange/api";
import { hubRoamingOpen } from "@/lib/exchange/gates";
import { parseDriverFilters } from "@/lib/emsp/driver-filters";
import { readRoamingMap, type MapBox } from "@/lib/emsp/driver-catalogue";

function parseBbox(raw: string | null): MapBox | null {
  if (!raw) return null;
  const parts = raw.split(",").map((x) => Number(x.trim()));
  if (parts.length !== 4 || parts.some((x) => !Number.isFinite(x))) return null;
  const [minLng, minLat, maxLng, maxLat] = parts as [number, number, number, number];
  if (minLng > maxLng || minLat > maxLat) return null;
  if (Math.abs(minLat) > 90 || Math.abs(maxLat) > 90) return null;
  if (Math.abs(minLng) > 180 || Math.abs(maxLng) > 180) return null;
  return { minLng, minLat, maxLng, maxLat };
}

export async function GET(req: NextRequest) {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const params = req.nextUrl.searchParams;
  const bbox = parseBbox(params.get("bbox"));
  if (!bbox) {
    return fail("bbox=minLng,minLat,maxLng,maxLat required", 400);
  }

  const locations = await readRoamingMap({
    bbox,
    filters: parseDriverFilters(params),
  });

  // «Закрыто» говорится прямо, а не выводится из пустого списка: пустая карта
  // при открытом хабе и карта без хаба — разные вещи, и экран пишет разное.
  return ok({ locations, closed: !hubRoamingOpen() });
}
