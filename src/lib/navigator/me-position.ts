// «Где я» — это видимая точка, а не только поездка камеры.
//
// До 2026-12-02 кнопка «Где я» в навигаторе и на карте телефона только
// запоминала координаты и подвигала камеру: по ним считались расстояния в
// списке, а самого человека на карте не было нарисовано нигде. Владелец так
// и сказал: «нажимаю, и я не вижу моей точки, которая будет мигать».
//
// Здесь — счётная часть этой точки: круг погрешности в метрах и решение
// «засечка сдвинулась или это дрожание приёмника». Рисование — в
// `src/components/navigator/me-layer.ts`, оно про maplibre и DOM.

import { distanceKm, type Centre } from "./areas";

export interface MeFix extends Centre {
  /** Радиус погрешности в метрах, как его даёт браузер; null — не сказал. */
  accuracyM: number | null;
}

/** Меньше этого круг не рисуем: точка и так в полтора десятка метров шириной. */
export const MIN_ACCURACY_M = 15;
/** Больше этого круг накрывает полгорода и только мешает. */
export const MAX_ACCURACY_M = 2000;
/** Насколько должна сдвинуться засечка, чтобы перерисовывать точку. */
export const MOVE_THRESHOLD_M = 5;

/** Один градус широты в метрах. По долготе — столько же, умноженное на cos(φ). */
const METRES_PER_DEGREE = 111_320;

export function accuracyRadiusM(raw: number | null | undefined): number {
  if (raw == null || !Number.isFinite(raw)) return MIN_ACCURACY_M;
  return Math.min(MAX_ACCURACY_M, Math.max(MIN_ACCURACY_M, raw));
}

/**
 * Круг погрешности как многоугольник в географических координатах.
 *
 * Радиус задаётся в метрах, поэтому круг остаётся кругом на любом масштабе и
 * на любой широте — в отличие от `circle-radius` у maplibre, который задаётся
 * в точках экрана и на карте Литвы растянулся бы в овал.
 */
export function accuracyCircle(
  fix: MeFix,
  steps = 64,
): GeoJSON.Feature<GeoJSON.Polygon> {
  const radius = accuracyRadiusM(fix.accuracyM);
  const dLat = radius / METRES_PER_DEGREE;
  const dLng = radius / (METRES_PER_DEGREE * Math.cos((fix.lat * Math.PI) / 180));

  const ring: [number, number][] = [];
  for (let i = 0; i < steps; i += 1) {
    const angle = (i / steps) * 2 * Math.PI;
    ring.push([fix.lng + dLng * Math.cos(angle), fix.lat + dLat * Math.sin(angle)]);
  }
  ring.push(ring[0]);

  return {
    type: "Feature",
    properties: { accuracyM: radius },
    geometry: { type: "Polygon", coordinates: [ring] },
  };
}

/**
 * Стоит ли перерисовывать точку. Приёмник телефона отдаёт засечку каждую
 * секунду и дрожит на месте метром-двумя: перерисовка на каждую засечку —
 * это дёргающаяся точка и зря разряженная батарея.
 */
export function movedEnough(was: MeFix | null, now: MeFix): boolean {
  if (!was) return true;
  if (accuracyRadiusM(was.accuracyM) !== accuracyRadiusM(now.accuracyM)) return true;
  return distanceKm(was, now) * 1000 >= MOVE_THRESHOLD_M;
}
