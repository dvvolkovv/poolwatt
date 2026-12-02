// §5 «Валидация: сравнение с номинальной мощностью, погодными данными…».
//
// Сравнение с номиналом в `minting.ts` было, сравнение с прогнозом — тоже, но
// прогноз приходил только если его присылал сам отправитель показания. Никто
// его не присылает, так что на деле ни одно показание с погодой не сверялось.
// Здесь берётся свой прогноз — Open-Meteo, без ключа и без счёта, — и из него
// считается ожидаемая выработка интервала.
//
// Только для солнца: кривая мощности ветряка требует модели турбины, высоты
// ступицы и плотности воздуха, а биогазу погода безразлична. Придумать им
// ожидание значило бы выдумать внешний мир, чего делать нельзя, поэтому они
// остаются как были.

import { AssetKind, AssetStatus, Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { intervalStartFor } from "@/lib/exchange/zone-service";

/** Обычная скидка на инвертор, нагрев, провода и пыль. */
export const PERFORMANCE_RATIO = 0.8;

const BASE_URL = process.env.OPEN_METEO_URL ?? "https://api.open-meteo.com/v1/forecast";
const FORECAST_DAYS = 2;

export interface RadiationPoint {
  at: Date;
  radiationWm2: number;
}

/**
 * Ожидаемая выработка солнечного объекта.
 *
 * `capacityKw` — паспортная мощность при 1000 Вт/м², отсюда и деление: панель
 * отдаёт свою мощность пропорционально тому, сколько света на неё падает.
 */
export function expectedKwhFor({
  capacityKw,
  radiationWm2,
  minutes,
}: {
  capacityKw: number;
  radiationWm2: number;
  minutes: number;
}): number {
  if (radiationWm2 <= 0 || capacityKw <= 0 || minutes <= 0) return 0;
  return capacityKw * (radiationWm2 / 1000) * PERFORMANCE_RATIO * (minutes / 60);
}

/** Разбор ответа площадки. Мусор — это пусто, а не исключение. */
export function parseRadiation(payload: unknown): RadiationPoint[] {
  const hourly = (payload as { hourly?: { time?: unknown; shortwave_radiation?: unknown } })
    ?.hourly;
  const times = Array.isArray(hourly?.time) ? hourly!.time : [];
  const values = Array.isArray(hourly?.shortwave_radiation)
    ? hourly!.shortwave_radiation
    : [];

  const out: RadiationPoint[] = [];
  for (let i = 0; i < times.length; i++) {
    const rawTime = times[i];
    const rawValue = values[i];
    if (typeof rawTime !== "string" || typeof rawValue !== "number") continue;
    // Площадка отдаёт местное время зоны объекта без суффикса; запрашиваем в
    // UTC (`timezone=UTC`), поэтому читаем как UTC.
    const at = new Date(`${rawTime}${rawTime.endsWith("Z") ? "" : "Z"}`);
    if (Number.isNaN(at.getTime())) continue;
    out.push({ at, radiationWm2: rawValue });
  }
  return out;
}

export type ForecastFetcher = (args: {
  latitude: number;
  longitude: number;
}) => Promise<unknown>;

const fetchFromOpenMeteo: ForecastFetcher = async ({ latitude, longitude }) => {
  const url = new URL(BASE_URL);
  url.searchParams.set("latitude", latitude.toFixed(4));
  url.searchParams.set("longitude", longitude.toFixed(4));
  url.searchParams.set("hourly", "shortwave_radiation");
  url.searchParams.set("timezone", "UTC");
  url.searchParams.set("forecast_days", String(FORECAST_DAYS));
  const answer = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!answer.ok) throw new Error(`open-meteo answered ${answer.status}`);
  return answer.json();
};

export interface RefreshOptions {
  fetchForecast?: ForecastFetcher;
}

/**
 * Забрать прогноз для каждого солнечного объекта с координатами и разложить
 * его по интервалам зоны. Возвращает число записанных интервалов.
 *
 * Неудача по одному объекту не роняет остальных и не затирает прежний прогноз:
 * устаревшее ожидание всё равно лучше, чем никакого.
 */
export async function refreshExpectations(options: RefreshOptions = {}): Promise<number> {
  const fetchForecast = options.fetchForecast ?? fetchFromOpenMeteo;

  const assets = await prisma.asset.findMany({
    where: {
      status: { in: [AssetStatus.ACTIVE, AssetStatus.TEST] },
      kind: { in: [AssetKind.SOLAR, AssetKind.MIXED] },
      latitude: { not: null },
      longitude: { not: null },
    },
    select: {
      id: true,
      capacityKw: true,
      latitude: true,
      longitude: true,
      gridZone: { select: { intervalMinutes: true } },
    },
  });

  let written = 0;
  for (const asset of assets) {
    let points: RadiationPoint[];
    try {
      points = parseRadiation(
        await fetchForecast({ latitude: asset.latitude!, longitude: asset.longitude! }),
      );
    } catch {
      continue;
    }
    if (points.length === 0) continue;

    const minutes = asset.gridZone.intervalMinutes;
    const perHour = Math.max(1, Math.floor(60 / minutes));
    const capacityKw = Number(asset.capacityKw);

    for (const point of points) {
      for (let slot = 0; slot < perHour; slot++) {
        const start = intervalStartFor(
          new Date(point.at.getTime() + slot * minutes * 60_000),
          minutes,
        );
        const expectedKwh = expectedKwhFor({
          capacityKw,
          radiationWm2: point.radiationWm2,
          minutes,
        });
        await prisma.weatherExpectation.upsert({
          where: { assetId_intervalStart: { assetId: asset.id, intervalStart: start } },
          create: {
            assetId: asset.id,
            intervalStart: start,
            expectedKwh: new Prisma.Decimal(expectedKwh.toFixed(3)),
            radiationWm2: new Prisma.Decimal(point.radiationWm2.toFixed(2)),
            fetchedAt: new Date(),
          },
          update: {
            expectedKwh: new Prisma.Decimal(expectedKwh.toFixed(3)),
            radiationWm2: new Prisma.Decimal(point.radiationWm2.toFixed(2)),
            fetchedAt: new Date(),
          },
        });
        written += 1;
      }
    }
  }
  return written;
}

/** Ожидание этого интервала, если оно есть. */
export async function readExpectation(
  assetId: string,
  intervalStart: Date,
): Promise<number | null> {
  const row = await prisma.weatherExpectation.findUnique({
    where: { assetId_intervalStart: { assetId, intervalStart } },
    select: { expectedKwh: true },
  });
  return row ? Number(row.expectedKwh) : null;
}
