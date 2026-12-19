/**
 * Чтение каталога роуминга для экранов водителя — карты (экран 1) и карточки
 * станции (экран 3).
 *
 * Три правила, которые держит этот файл:
 *
 *   * **закрытый гейт — пустой ответ, а не исключение.** Пока нет договора с
 *     хабом, чужих станций нет вовсе, и экран обязан нарисоваться и сказать,
 *     чего он ждёт. Страница, которая падает от закрытой возможности, —
 *     худший из способов это сообщить;
 *   * **снятая станция на карту не возвращается.** `removedAt` значит, что хаб
 *     перестал её отдавать; строка остаётся ради сеансов прошлого года, но
 *     водителю её предлагать нельзя;
 *   * **станция без действующего тарифа помечена**, а не спрятана. Требование
 *     ТЗ («станция без тарифа помечена») и критерий приёмки первой истории:
 *     видеть её надо, стартовать на ней нельзя.
 *
 * Оплата в PLWT — наша сторона, а не свойство чужой станции: когда удержание
 * PLWT закрыто гейтом, в PLWT нельзя оплатить ни одну станцию, и фильтр
 * честно отдаёт пусто вместо того, чтобы показывать станции, где оплатить
 * так всё равно не выйдет.
 */

import { hubRoamingOpen, plwtHoldsOpen } from "@/lib/exchange/gates";
import { prisma } from "@/lib/prisma";
import { num } from "@/lib/exchange/decimal";

import { readTariffForConnector } from "./catalogue";
import { PRIMARY_HUB_ID } from "./hubs";
import { TariffUnknownError } from "./tariff";
import { freshnessOf, type Freshness } from "./freshness";
import type { DriverFilters } from "./driver-filters";

type Env = Record<string, string | undefined>;
type Db = typeof prisma;

/** Сколько станций отдаётся на один прямоугольник карты. */
export const MAP_LIMIT = 300;

export type MapBox = {
  minLng: number;
  minLat: number;
  maxLng: number;
  maxLat: number;
};

export type DriverMapLocation = {
  id: string;
  locationId: string;
  name: string;
  address: string;
  city: string;
  countryCode: string;
  lat: number;
  lng: number;
  operator: { key: string; name: string };
  evseCount: number;
  availableCount: number;
  maxPowerKw: number | null;
  standards: string[];
  hasTariff: boolean;
  freshness: Freshness;
};

export type DriverConnectorView = {
  connectorId: string;
  standard: string;
  format: string;
  powerType: string;
  maxPowerKw: number | null;
  /** Цена за кВт·ч из действующего тарифа; `null` — тарифа нет. */
  energyPrice: { amount: number; currency: string } | null;
};

export type DriverEvseView = {
  id: string;
  evseId: string;
  status: string;
  maxPowerKw: number | null;
  floorLevel: string | null;
  freshness: Freshness;
  connectors: DriverConnectorView[];
};

export type DriverLocationCard = {
  id: string;
  hubId: string;
  locationId: string;
  name: string;
  address: string;
  city: string;
  postalCode: string | null;
  countryCode: string;
  lat: number;
  lng: number;
  timeZone: string;
  openingHours: unknown;
  photos: string[];
  operator: { key: string; name: string; website: string | null; countryCode: string };
  evses: DriverEvseView[];
};

const operatorKey = (party: { countryCode: string; partyId: string }): string =>
  `${party.countryCode}*${party.partyId}`;

const decimal = (value: { toString(): string } | null): number | null =>
  value === null ? null : num(value as never);

/** Идентификаторы тарифов, которые сейчас действуют. */
async function liveTariffIds(
  db: Db,
  hubId: string,
  ids: readonly string[],
  at: Date,
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db.roamingTariff.findMany({
    where: { hubId, tariffId: { in: [...new Set(ids)] }, removedAt: null },
    select: { tariffId: true, validFrom: true, validTo: true },
  });
  return new Set(
    rows
      .filter((r) => !(r.validFrom && r.validFrom > at) && !(r.validTo && r.validTo < at))
      .map((r) => r.tariffId),
  );
}

export async function readRoamingMap(
  input: { hubId?: string; bbox: MapBox; filters: DriverFilters; now?: Date },
  env: Env = process.env,
  db: Db = prisma,
): Promise<DriverMapLocation[]> {
  if (!hubRoamingOpen(env)) return [];
  if (input.filters.payPlwt && !plwtHoldsOpen(env)) return [];

  const now = input.now ?? new Date();
  const { bbox, filters } = input;
  const hubId = input.hubId ?? PRIMARY_HUB_ID;

  const rows = await db.roamingLocation.findMany({
    where: {
      hubId,
      removedAt: null,
      latitude: { gte: bbox.minLat, lte: bbox.maxLat },
      longitude: { gte: bbox.minLng, lte: bbox.maxLng },
      ...(filters.operators.length
        ? {
            party: {
              OR: filters.operators.map((key) => {
                const [countryCode, partyId] = key.split("*");
                return { countryCode: countryCode ?? "", partyId: partyId ?? "" };
              }),
            },
          }
        : {}),
    },
    include: {
      party: true,
      evses: {
        where: { removedAt: null },
        include: { connectors: { where: { removedAt: null } } },
      },
    },
    take: MAP_LIMIT,
    orderBy: { locationId: "asc" },
  });

  const tariffIds = rows.flatMap((r) => r.evses.flatMap((e) => e.connectors.flatMap((c) => c.tariffIds)));
  const live = await liveTariffIds(db, hubId, tariffIds, now);

  const views: DriverMapLocation[] = rows.map((row) => {
    const connectors = row.evses.flatMap((e) => e.connectors);
    const powers = [
      ...row.evses.map((e) => decimal(e.maxPowerKw)),
      ...connectors.map((c) => decimal(c.maxPowerKw)),
    ].filter((x): x is number => x !== null);

    // Самая свежая отметка станции: статус станции — это статус её точек.
    const statusAt = row.evses
      .map((e) => e.statusAt)
      .filter((x): x is Date => x !== null)
      .sort((a, b) => b.getTime() - a.getTime())[0];

    return {
      id: row.id,
      locationId: row.locationId,
      name: row.name ?? row.address,
      address: row.address,
      city: row.city,
      countryCode: row.countryCode,
      lat: num(row.latitude),
      lng: num(row.longitude),
      operator: { key: operatorKey(row.party), name: row.party.name },
      evseCount: row.evses.length,
      availableCount: row.evses.filter((e) => e.status === "AVAILABLE").length,
      maxPowerKw: powers.length ? Math.max(...powers) : null,
      standards: [...new Set(connectors.map((c) => c.standard))],
      hasTariff: connectors.some((c) => c.tariffIds.some((id) => live.has(id))),
      freshness: freshnessOf(statusAt ?? null, now),
    };
  });

  return views.filter((view) => {
    if (filters.standards.length && !view.standards.some((s) => filters.standards.includes(s))) {
      return false;
    }
    if (filters.availableOnly && view.availableCount === 0) return false;
    if (filters.powerMin !== null && (view.maxPowerKw ?? 0) < filters.powerMin) return false;
    if (filters.powerMax !== null && (view.maxPowerKw ?? 0) > filters.powerMax) return false;
    return true;
  });
}

export async function readRoamingLocation(
  id: string,
  env: Env = process.env,
  db: Db = prisma,
  now: Date = new Date(),
): Promise<DriverLocationCard | null> {
  if (!hubRoamingOpen(env)) return null;

  const row = await db.roamingLocation.findFirst({
    where: { id, removedAt: null },
    include: {
      party: true,
      evses: {
        where: { removedAt: null },
        orderBy: { evseId: "asc" },
        include: { connectors: { where: { removedAt: null }, orderBy: { connectorId: "asc" } } },
      },
    },
  });
  if (!row) return null;

  const evses: DriverEvseView[] = [];
  for (const evse of row.evses) {
    const connectors: DriverConnectorView[] = [];
    for (const connector of evse.connectors) {
      connectors.push({
        connectorId: connector.connectorId,
        standard: connector.standard,
        format: connector.format,
        powerType: connector.powerType,
        maxPowerKw: decimal(connector.maxPowerKw),
        energyPrice: await energyPriceOf(
          { hubId: row.hubId, evseId: evse.evseId, connectorId: connector.connectorId, at: now },
          env,
          db,
        ),
      });
    }
    evses.push({
      id: evse.id,
      evseId: evse.evseId,
      status: evse.status,
      maxPowerKw: decimal(evse.maxPowerKw),
      floorLevel: evse.floorLevel,
      freshness: freshnessOf(evse.statusAt, now),
      connectors,
    });
  }

  return {
    id: row.id,
    hubId: row.hubId,
    locationId: row.locationId,
    name: row.name ?? row.address,
    address: row.address,
    city: row.city,
    postalCode: row.postalCode,
    countryCode: row.countryCode,
    lat: num(row.latitude),
    lng: num(row.longitude),
    timeZone: row.timeZone,
    openingHours: row.openingHours,
    photos: row.photos,
    operator: {
      key: operatorKey(row.party),
      name: row.party.name,
      website: row.party.website,
      countryCode: row.party.countryCode,
    },
    evses,
  };
}

/**
 * Цена за кВт·ч для карточки. Берётся первая энергетическая составляющая
 * действующего тарифа — это «от скольки», а не итог: итог считает движок по
 * периодам сеанса, и на карточке его быть не может.
 */
async function energyPriceOf(
  input: { hubId: string; evseId: string; connectorId: string; at: Date },
  env: Env,
  db: Db,
): Promise<{ amount: number; currency: string } | null> {
  try {
    const tariff = await readTariffForConnector(input, env, db);
    for (const element of tariff.elements) {
      for (const component of element.priceComponents) {
        if (component.type === "ENERGY") {
          return { amount: component.price, currency: tariff.currency };
        }
      }
    }
    return null;
  } catch (err) {
    if (err instanceof TariffUnknownError) return null;
    throw err;
  }
}

/**
 * Точка по EVSE ID — отсюда открывается карточка после сканирования QR.
 * Хаб в ключ не входит: EVSE ID принадлежит оператору и не меняется от того,
 * через какой хаб он к нам приехал, а две записи об одной розетке — это одна
 * розетка.
 */
export async function findRoamingEvse(
  evseId: string,
  env: Env = process.env,
  db: Db = prisma,
): Promise<{ location: DriverLocationCard; evse: DriverEvseView } | null> {
  if (!hubRoamingOpen(env)) return null;

  const row = await db.roamingEvse.findFirst({
    where: { evseId, removedAt: null },
    select: { locationRowId: true, evseId: true },
  });
  if (!row) return null;

  const location = await readRoamingLocation(row.locationRowId, env, db);
  if (!location) return null;

  const evse = location.evses.find((e) => e.evseId === row.evseId);
  return evse ? { location, evse } : null;
}
