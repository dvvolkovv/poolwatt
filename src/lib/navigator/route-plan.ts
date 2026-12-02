// §32.1 — «Водитель строит маршрут в навигаторе; приложение предлагает
// станции по пути с учётом заряда батареи (если машина подключена) или по
// введённому запасу хода».
//
// Заряд из машины — это §38 и API автопроизводителя, то есть не наше (US-39
// ждёт владельца). Введённый запас хода — наше целиком, и при закрытии US-30
// его отложили заодно с данными машины. Здесь он есть.
//
// Маршрут — прямая от начала к концу, а «по пути» — коридор вокруг неё.
// Дорожного маршрутизатора у нас нет, подключать его — решение владельца
// (деньги и лицензия на карты), и делать вид, что мы считаем по дорогам, было
// бы неправдой. Поэтому прямая, и на экране так и сказано: расстояние по
// прямой, запас хода считается с резервом.

import { type Centre, distanceKm } from "./areas";
import { searchPoints, type FoundPoint } from "@/lib/points/point-search";

/** Какую долю запаса хода оставляем нетронутой: на нуле не приезжают. */
export const RANGE_RESERVE = 0.1;
/** Насколько в стороне от прямой пункт всё ещё «по пути». */
export const DEFAULT_CORRIDOR_KM = 15;

export interface RoutePoint {
  id: string;
  latitude: number;
  longitude: number;
}

export interface Projection {
  /** Сколько километров от начала маршрута до проекции пункта на прямую. */
  progressKm: number;
  /** Сколько километров в сторону от прямой. */
  detourKm: number;
}

/**
 * Проекция точки на отрезок маршрута.
 *
 * Считается в плоскости: на пятидесяти-пятисот километрах поправка на кривизну
 * земли меньше, чем ширина коридора, а расстояния между точками всё равно
 * берутся по большой окружности (`distanceKm`).
 */
export function projectOntoRoute(from: Centre, to: Centre, point: Centre): Projection {
  const midLat = ((from.lat + to.lat) / 2) * (Math.PI / 180);
  const kx = Math.cos(midLat);

  const ax = from.lng * kx;
  const ay = from.lat;
  const bx = to.lng * kx;
  const by = to.lat;
  const px = point.lng * kx;
  const py = point.lat;

  const dx = bx - ax;
  const dy = by - ay;
  const lengthSq = dx * dx + dy * dy;
  const t = lengthSq === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSq));

  const foot: Centre = { lat: ay + t * dy, lng: (ax + t * dx) / kx };
  return {
    progressKm: distanceKm(from, foot),
    detourKm: distanceKm(point, foot),
  };
}

export interface RouteStop<T extends RoutePoint = RoutePoint> {
  id: string;
  progressKm: number;
  detourKm: number;
  /** Доедем ли туда на названном запасе хода, с резервом. */
  reachable: boolean;
  point: T;
}

export interface RoutePlan<T extends RoutePoint = RoutePoint> {
  /** Расстояние по прямой между началом и концом. */
  distanceKm: number;
  rangeKm: number | null;
  /** Сколько из запаса хода можно потратить. */
  usableKm: number | null;
  /** Нужна ли остановка: конец маршрута дальше, чем можно уехать. */
  needsStop: boolean;
  /** Самый далёкий достижимый пункт, когда остановка нужна. */
  recommendedId: string | null;
  stops: RouteStop<T>[];
}

export interface PlanArgs<T extends RoutePoint = RoutePoint> {
  from: Centre;
  to: Centre;
  /** Введённый запас хода в километрах; null — «не знаю, покажи путь». */
  rangeKm: number | null;
  corridorKm?: number;
  points: T[];
}

export function planAlongRoute<T extends RoutePoint>(args: PlanArgs<T>): RoutePlan<T> {
  const corridorKm = args.corridorKm ?? DEFAULT_CORRIDOR_KM;
  const distance = distanceKm(args.from, args.to);
  const usableKm =
    args.rangeKm == null || args.rangeKm <= 0 ? null : args.rangeKm * (1 - RANGE_RESERVE);

  const stops: RouteStop<T>[] = [];
  for (const point of args.points) {
    const centre: Centre = { lat: point.latitude, lng: point.longitude };
    const projection = projectOntoRoute(args.from, args.to, centre);
    if (projection.detourKm > corridorKm) continue;
    stops.push({
      id: point.id,
      progressKm: projection.progressKm,
      detourKm: projection.detourKm,
      // Отклонение в сторону тоже надо проехать — и туда, и назад.
      reachable:
        usableKm == null || projection.progressKm + projection.detourKm * 2 <= usableKm,
      point,
    });
  }
  stops.sort((a, b) => a.progressKm - b.progressKm);

  const needsStop = usableKm != null && distance > usableKm;
  const recommended = needsStop
    ? [...stops].filter((s) => s.reachable).sort((a, b) => b.progressKm - a.progressKm)[0]
    : undefined;

  return {
    distanceKm: distance,
    rangeKm: args.rangeKm,
    usableKm,
    needsStop,
    recommendedId: recommended?.id ?? null,
    stops,
  };
}

// ─── План по живым пунктам ────────────────────────────────────────────────

/**
 * Пункты по пути из базы: рамка вокруг маршрута с запасом на коридор, затем
 * тот же отбор, что выше. Фильтры §27 (разъём, мощность, «свободен сейчас»)
 * передаются как есть: водителю по пути нужен его разъём, а не любой.
 */
export async function planRouteForDriver(args: {
  from: Centre;
  to: Centre;
  rangeKm: number | null;
  corridorKm?: number;
  connector?: string | null;
  minPowerKw?: number | null;
  freeOnly?: boolean;
}): Promise<RoutePlan<FoundPoint>> {
  const corridorKm = args.corridorKm ?? DEFAULT_CORRIDOR_KM;
  // Градус широты —примерно 111 км; по долготе — меньше, поэтому рамка берётся с
  // запасом по широте для обеих осей: лишние пункты всё равно отсеет коридор.
  const pad = corridorKm / 111 + 0.05;
  const bbox = {
    south: Math.min(args.from.lat, args.to.lat) - pad,
    north: Math.max(args.from.lat, args.to.lat) + pad,
    west: Math.min(args.from.lng, args.to.lng) - pad,
    east: Math.max(args.from.lng, args.to.lng) + pad,
  };

  const found = await searchPoints({
    bbox,
    connector: args.connector ?? null,
    minPowerKw: args.minPowerKw ?? null,
    freeOnly: args.freeOnly ?? false,
    near: args.from,
  });

  return planAlongRoute({
    from: args.from,
    to: args.to,
    rangeKm: args.rangeKm,
    corridorKm,
    points: found.map((point) => ({ ...point, id: point.id })),
  });
}
