// Этап 5 единого ТЗ, часть «б»: «карта энергии (производство, накопление,
// потребление, профицит по регионам и часам)».
//
// Часть 5-а дала срез по зонам за сутки прямо на лендинге. Здесь два разреза,
// которых там нет: по странам (регион ТЗ — страна над торговыми зонами) и по
// часам суток (ответ на «когда в сети лишняя энергия»).
//
// Каждая величина берётся из своего факта и ничего не достраивает:
// производство — подтверждённые показания, потребление — списанные зарядки,
// биржа — сделки, движение хранилища — журнал диспетчера. Профицит =
// выработано минус продано, не ниже нуля: это то, что никто не забрал.
//
// Почасовой профиль зоны с одним-двумя объектами — это график жизни одного
// дома: когда там светло и когда дома никого. Поэтому в почасовой разрез
// идут только зоны от MIN_ASSETS_FOR_HOURLY действующих объектов, а страница
// говорит, сколько зон скрыто и почему. Суточные итоги по зоне остаются —
// они и так показаны на лендинге.

import type { Prisma, PrismaClient } from "@prisma/client";

import { num, numOrNull } from "@/lib/exchange/decimal";
import { roundKwh } from "@/lib/exchange/precision";
import { prisma } from "@/lib/prisma";

type Db = PrismaClient | Prisma.TransactionClient;

export const PERIODS = [1, 7, 30] as const;
export type Period = (typeof PERIODS)[number];

/** Ниже этого числа действующих объектов почасовой профиль зоны не публикуется. */
export const MIN_ASSETS_FOR_HOURLY = 3;

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** Чужое значение периода — это семь суток, а не ошибка: витрина не спорит. */
export function periodFrom(raw: string | null | undefined): Period {
  const value = Number(raw);
  return (PERIODS as readonly number[]).includes(value) ? (value as Period) : 7;
}

export interface EnergyFlow {
  /** Подтверждённая выработка, кВт·ч. */
  producedKwh: number;
  /** Списанные по факту зарядки, кВт·ч. */
  consumedKwh: number;
  /** Прошло через биржу, кВт·ч. */
  tradedKwh: number;
  /** Выработано минус продано, не ниже нуля. */
  surplusKwh: number;
  /** Ушло в хранилища и вернулось из них за период, кВт·ч. */
  bankedKwh: number;
  releasedKwh: number;
}

export interface ZoneFlow extends EnergyFlow {
  zoneId: string;
  code: string;
  country: string;
  name: string;
  currency: string;
  price: number | null;
  priceAt: Date | null;
  assetCount: number;
  storedKwh: number;
  storageCapacityKwh: number;
  /** Хватает ли объектов, чтобы показывать почасовой профиль зоны. */
  hourlyVisible: boolean;
}

export interface CountryFlow extends EnergyFlow {
  country: string;
  zoneCount: number;
  assetCount: number;
  storedKwh: number;
  storageCapacityKwh: number;
}

export interface HourFlow extends EnergyFlow {
  /** Час суток в UTC, как и интервалы показаний. */
  hour: number;
}

export interface DayFlow extends EnergyFlow {
  /** Начало суток в UTC. */
  day: Date;
}

export interface KindFlow {
  kind: string;
  producedKwh: number;
  assetCount: number;
}

export interface EnergyAnalytics {
  from: Date;
  to: Date;
  /** Сколько суток охватывает окно. У открытой карты это `Period`. */
  days: number;
  countries: CountryFlow[];
  zones: ZoneFlow[];
  hours: HourFlow[];
  /** Ряд по суткам — только по просьбе: открытой карте он не нужен. */
  daily: DayFlow[];
  /** Разрез выработки по типу источника — тоже по просьбе. */
  kinds: KindFlow[];
  /** Сколько зон не попало в почасовой разрез из-за правила выше. */
  hiddenZones: number;
}

/**
 * Что посчитать сверх открытой карты. `from` — начало окна вместо «ровно
 * столько суток назад»: подписке нужны целые сутки, а не половина первых.
 */
export interface AnalyticsOptions {
  from?: Date;
  daily?: boolean;
  kinds?: boolean;
}

function emptyFlow(): EnergyFlow {
  return {
    producedKwh: 0,
    consumedKwh: 0,
    tradedKwh: 0,
    surplusKwh: 0,
    bankedKwh: 0,
    releasedKwh: 0,
  };
}

/** Профицит пересчитывается на каждом уровне из собственных сумм. */
function sealed(flow: EnergyFlow): EnergyFlow {
  return {
    producedKwh: roundKwh(flow.producedKwh),
    consumedKwh: roundKwh(flow.consumedKwh),
    tradedKwh: roundKwh(flow.tradedKwh),
    surplusKwh: roundKwh(Math.max(0, flow.producedKwh - flow.tradedKwh)),
    bankedKwh: roundKwh(flow.bankedKwh),
    releasedKwh: roundKwh(flow.releasedKwh),
  };
}

function amountOf(row: { after: unknown }): number {
  const after = row.after;
  if (!after || typeof after !== "object") return 0;
  const value = (after as Record<string, unknown>).amountKwh;
  return typeof value === "number" ? value : Number(value ?? 0) || 0;
}

/**
 * Карта энергии за период: страны, зоны и профиль суток. Зоны без единого
 * действующего объекта не попадают никуда — пустая строка на карте говорит о
 * коде, а не о сети.
 */
export async function readEnergyAnalytics(
  days: number = 7,
  now = new Date(),
  db: Db = prisma,
  opts: AnalyticsOptions = {},
): Promise<EnergyAnalytics> {
  const to = now;
  const from = opts.from ?? new Date(now.getTime() - days * DAY_MS);

  const [zones, assets, readings, trades, payments] = await Promise.all([
    db.gridZone.findMany({
      select: {
        id: true,
        code: true,
        country: true,
        name: true,
        currency: true,
        spotPrice: true,
        spotPriceAt: true,
      },
      orderBy: { code: "asc" },
    }),
    db.asset.findMany({
      where: { status: "ACTIVE" },
      select: {
        id: true,
        kind: true,
        gridZoneId: true,
        storedKwh: true,
        storageKwh: true,
      },
    }),
    db.meterReading.findMany({
      // Выработка — только первый канал: потребление дома (§30, US-27) к
      // выработке зоны отношения не имеет.
      where: {
        kind: "GENERATION",
        validationStatus: "VALID",
        intervalStart: { gte: from, lt: to },
      },
      select: { zoneId: true, assetId: true, intervalStart: true, energyKwh: true },
    }),
    db.trade.findMany({
      where: { executedAt: { gte: from, lt: to } },
      select: { zoneId: true, executedAt: true, amountKwh: true },
    }),
    db.payment.findMany({
      where: { status: "CAPTURED", capturedAt: { gte: from, lt: to } },
      select: { zoneId: true, capturedAt: true, requestedKwh: true },
    }),
  ]);

  // Объекты по зонам: заодно это и есть список зон, которые вообще на карте.
  const assetsByZone = new Map<
    string,
    { count: number; storedKwh: number; capacityKwh: number }
  >();
  const zoneOfAsset = new Map<string, string>();
  for (const asset of assets) {
    zoneOfAsset.set(asset.id, asset.gridZoneId);
    const slot = assetsByZone.get(asset.gridZoneId) ?? {
      count: 0,
      storedKwh: 0,
      capacityKwh: 0,
    };
    slot.count += 1;
    slot.storedKwh += num(asset.storedKwh);
    slot.capacityKwh += num(asset.storageKwh);
    assetsByZone.set(asset.gridZoneId, slot);
  }

  // Движение хранилищ живёт в журнале диспетчера, у строки нет зоны — её даёт
  // объект. Поэтому запрос идёт по объектам, которые на карте уже есть.
  const moves =
    assets.length === 0
      ? []
      : await db.auditLog.findMany({
          where: {
            entity: "Asset",
            entityId: { in: assets.map((a) => a.id) },
            action: { in: ["storage.banked", "storage.released"] },
            at: { gte: from, lt: to },
          },
          select: { entityId: true, action: true, after: true, at: true },
        });

  const zoneFlows = new Map<string, EnergyFlow>();
  const hourFlows = new Map<string, Map<number, EnergyFlow>>();
  const dayFlows = new Map<string, Map<number, EnergyFlow>>();
  const kindOfAsset = new Map(assets.map((a) => [a.id, String(a.kind)]));
  const producedByKindZone = new Map<string, Map<string, number>>();

  const flowOf = (zoneId: string): EnergyFlow => {
    const existing = zoneFlows.get(zoneId);
    if (existing) return existing;
    const fresh = emptyFlow();
    zoneFlows.set(zoneId, fresh);
    return fresh;
  };
  /** Сутки — ключом времени начала дня, чтобы ряд не зависел от часового пояса. */
  const dayOf = (zoneId: string, at: Date): EnergyFlow => {
    const byDay = dayFlows.get(zoneId) ?? new Map<number, EnergyFlow>();
    dayFlows.set(zoneId, byDay);
    const key = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate());
    const existing = byDay.get(key);
    if (existing) return existing;
    const fresh = emptyFlow();
    byDay.set(key, fresh);
    return fresh;
  };
  const hourOf = (zoneId: string, hour: number): EnergyFlow => {
    const byHour = hourFlows.get(zoneId) ?? new Map<number, EnergyFlow>();
    hourFlows.set(zoneId, byHour);
    const existing = byHour.get(hour);
    if (existing) return existing;
    const fresh = emptyFlow();
    byHour.set(hour, fresh);
    return fresh;
  };

  for (const row of readings) {
    const kwh = num(row.energyKwh);
    flowOf(row.zoneId).producedKwh += kwh;
    hourOf(row.zoneId, row.intervalStart.getUTCHours()).producedKwh += kwh;
    dayOf(row.zoneId, row.intervalStart).producedKwh += kwh;
    if (opts.kinds) {
      const kind = kindOfAsset.get(row.assetId);
      if (kind) {
        const byKind = producedByKindZone.get(row.zoneId) ?? new Map<string, number>();
        producedByKindZone.set(row.zoneId, byKind);
        byKind.set(kind, (byKind.get(kind) ?? 0) + kwh);
      }
    }
  }
  for (const row of trades) {
    const kwh = num(row.amountKwh);
    flowOf(row.zoneId).tradedKwh += kwh;
    hourOf(row.zoneId, row.executedAt.getUTCHours()).tradedKwh += kwh;
    dayOf(row.zoneId, row.executedAt).tradedKwh += kwh;
  }
  for (const row of payments) {
    const kwh = num(row.requestedKwh);
    const at = row.capturedAt;
    if (!at) continue;
    flowOf(row.zoneId).consumedKwh += kwh;
    hourOf(row.zoneId, at.getUTCHours()).consumedKwh += kwh;
    dayOf(row.zoneId, at).consumedKwh += kwh;
  }
  for (const row of moves) {
    const zoneId = zoneOfAsset.get(row.entityId);
    if (!zoneId) continue;
    const kwh = amountOf(row);
    const key = row.action === "storage.released" ? "releasedKwh" : "bankedKwh";
    flowOf(zoneId)[key] += kwh;
    hourOf(zoneId, row.at.getUTCHours())[key] += kwh;
    dayOf(zoneId, row.at)[key] += kwh;
  }

  const zoneRows: ZoneFlow[] = [];
  for (const zone of zones) {
    const assetRow = assetsByZone.get(zone.id);
    if (!assetRow || assetRow.count === 0) continue;
    zoneRows.push({
      zoneId: zone.id,
      code: zone.code,
      country: zone.country,
      name: zone.name,
      currency: zone.currency,
      price: numOrNull(zone.spotPrice),
      priceAt: zone.spotPriceAt ?? null,
      assetCount: assetRow.count,
      storedKwh: roundKwh(assetRow.storedKwh),
      storageCapacityKwh: roundKwh(assetRow.capacityKwh),
      hourlyVisible: assetRow.count >= MIN_ASSETS_FOR_HOURLY,
      ...sealed(zoneFlows.get(zone.id) ?? emptyFlow()),
    });
  }
  zoneRows.sort(
    (a, b) => b.surplusKwh - a.surplusKwh || a.code.localeCompare(b.code),
  );

  const byCountry = new Map<string, CountryFlow>();
  for (const zone of zoneRows) {
    const row =
      byCountry.get(zone.country) ??
      ({
        country: zone.country,
        zoneCount: 0,
        assetCount: 0,
        storedKwh: 0,
        storageCapacityKwh: 0,
        ...emptyFlow(),
      } satisfies CountryFlow);
    row.zoneCount += 1;
    row.assetCount += zone.assetCount;
    row.storedKwh += zone.storedKwh;
    row.storageCapacityKwh += zone.storageCapacityKwh;
    row.producedKwh += zone.producedKwh;
    row.consumedKwh += zone.consumedKwh;
    row.tradedKwh += zone.tradedKwh;
    row.bankedKwh += zone.bankedKwh;
    row.releasedKwh += zone.releasedKwh;
    byCountry.set(zone.country, row);
  }
  const countryRows = [...byCountry.values()]
    .map((row) => ({
      ...row,
      storedKwh: roundKwh(row.storedKwh),
      storageCapacityKwh: roundKwh(row.storageCapacityKwh),
      ...sealed(row),
    }))
    .sort((a, b) => b.surplusKwh - a.surplusKwh || a.country.localeCompare(b.country));

  // Профиль суток — только по зонам, которым правило разрешает.
  const open = zoneRows.filter((zone) => zone.hourlyVisible);
  const hours: HourFlow[] = [];
  for (let hour = 0; hour < 24; hour += 1) {
    const total = emptyFlow();
    for (const zone of open) {
      const slot = hourFlows.get(zone.zoneId)?.get(hour);
      if (!slot) continue;
      total.producedKwh += slot.producedKwh;
      total.consumedKwh += slot.consumedKwh;
      total.tradedKwh += slot.tradedKwh;
      total.bankedKwh += slot.bankedKwh;
      total.releasedKwh += slot.releasedKwh;
    }
    hours.push({ hour, ...sealed(total) });
  }

  // Ряд по суткам — по тем же зонам, что и профиль суток: правило о малых
  // зонах одно, и ряд по дням зоны с одним объектом тоже рассказывал бы, в
  // какие дни дома никого не было.
  const daily: DayFlow[] = [];
  if (opts.daily) {
    const first = Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate());
    for (let key = first; key <= to.getTime(); key += DAY_MS) {
      const total = emptyFlow();
      for (const zone of open) {
        const slot = dayFlows.get(zone.zoneId)?.get(key);
        if (!slot) continue;
        total.producedKwh += slot.producedKwh;
        total.consumedKwh += slot.consumedKwh;
        total.tradedKwh += slot.tradedKwh;
        total.bankedKwh += slot.bankedKwh;
        total.releasedKwh += slot.releasedKwh;
      }
      daily.push({ day: new Date(key), ...sealed(total) });
    }
  }

  const kinds: KindFlow[] = [];
  if (opts.kinds) {
    const produced = new Map<string, number>();
    const counted = new Map<string, number>();
    const openIds = new Set(open.map((zone) => zone.zoneId));
    for (const asset of assets) {
      if (!openIds.has(asset.gridZoneId)) continue;
      const kind = String(asset.kind);
      counted.set(kind, (counted.get(kind) ?? 0) + 1);
    }
    for (const [zoneId, byKind] of producedByKindZone) {
      if (!openIds.has(zoneId)) continue;
      for (const [kind, kwh] of byKind) {
        produced.set(kind, (produced.get(kind) ?? 0) + kwh);
      }
    }
    for (const [kind, kwh] of produced) {
      kinds.push({
        kind,
        producedKwh: roundKwh(kwh),
        assetCount: counted.get(kind) ?? 0,
      });
    }
    kinds.sort((a, b) => b.producedKwh - a.producedKwh || a.kind.localeCompare(b.kind));
  }

  return {
    from,
    to,
    days,
    countries: countryRows,
    zones: zoneRows,
    hours,
    daily,
    kinds,
    hiddenZones: zoneRows.length - open.length,
  };
}
