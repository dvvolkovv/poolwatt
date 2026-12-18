// Этап 5 единого ТЗ, блок 3 лендинга: «Карта энергии. Где энергия
// производится, накапливается, где профицит».
//
// Карта считается по торговым зонам — это самая мелкая единица, у которой на
// сегодня есть и цена, и объекты, и сделки. Профицит по часам суток и по
// регионам мельче зоны — следующая часть этапа 5; здесь нужен живой срез за
// сутки, который можно показать на первой странице.
//
// Считается только подтверждённое: показания в `VALID` и объекты в
// `ACTIVE`. Иначе карта показывала бы заявленное — а заявить можно что угодно.

import { prisma } from "@/lib/prisma";

export interface EnergyMapZone {
  zoneId: string;
  code: string;
  country: string;
  name: string;
  currency: string;
  /** Подтверждённая выработка за 24 часа, кВт·ч. */
  producedKwh: number;
  /** Продано на бирже за те же 24 часа, кВт·ч. */
  soldKwh: number;
  /** Выработано минус продано, не меньше нуля. */
  surplusKwh: number;
  /** Сейчас в хранилищах зоны, кВт·ч. */
  storedKwh: number;
  /** Ёмкость хранилищ зоны, кВт·ч. */
  storageCapacityKwh: number;
  /** Цена зоны и когда она была снята; пусто — цены нет. */
  price: number | null;
  priceAt: Date | null;
  /** Действующих объектов в зоне. */
  assetCount: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function toNumber(value: unknown): number {
  if (value === null || value === undefined) return 0;
  return Number(value);
}

/**
 * Срез по всем зонам за последние сутки. Зоны без единого действующего объекта
 * в ответ не попадают: пустая строка на карте говорит о коде, а не о сети.
 */
export async function readEnergyMap(now = new Date()): Promise<EnergyMapZone[]> {
  const since = new Date(now.getTime() - DAY_MS);

  const [zones, assets, readings, trades] = await Promise.all([
    prisma.gridZone.findMany({ orderBy: { code: "asc" } }),
    prisma.asset.groupBy({
      by: ["gridZoneId"],
      where: { status: "ACTIVE" },
      _sum: { storedKwh: true, storageKwh: true },
      _count: { _all: true },
    }),
    prisma.meterReading.groupBy({
      by: ["zoneId"],
      where: { kind: "GENERATION", validationStatus: "VALID", intervalStart: { gte: since } },
      _sum: { energyKwh: true },
    }),
    prisma.trade.groupBy({
      by: ["zoneId"],
      where: { executedAt: { gte: since } },
      _sum: { amountKwh: true },
    }),
  ]);

  const assetByZone = new Map(assets.map((row) => [row.gridZoneId, row]));
  const readingByZone = new Map(readings.map((row) => [row.zoneId, row]));
  const tradeByZone = new Map(trades.map((row) => [row.zoneId, row]));

  const rows: EnergyMapZone[] = [];
  for (const zone of zones) {
    const assetRow = assetByZone.get(zone.id);
    const assetCount = assetRow?._count._all ?? 0;
    if (assetCount === 0) continue;

    const producedKwh = toNumber(readingByZone.get(zone.id)?._sum.energyKwh);
    const soldKwh = toNumber(tradeByZone.get(zone.id)?._sum.amountKwh);
    rows.push({
      zoneId: zone.id,
      code: zone.code,
      country: zone.country,
      name: zone.name,
      currency: zone.currency,
      producedKwh,
      soldKwh,
      surplusKwh: Math.max(0, producedKwh - soldKwh),
      storedKwh: toNumber(assetRow?._sum.storedKwh),
      storageCapacityKwh: toNumber(assetRow?._sum.storageKwh),
      price: zone.spotPrice === null ? null : Number(zone.spotPrice),
      priceAt: zone.spotPriceAt ?? null,
      assetCount,
    });
  }

  // Сначала там, где энергии больше всего некуда деть: это и есть ответ на
  // вопрос «где профицит», ради которого блок и существует.
  rows.sort((a, b) => b.surplusKwh - a.surplusKwh || a.code.localeCompare(b.code));
  return rows;
}
