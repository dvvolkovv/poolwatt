// Приём каталога чужих станций — зеркало модулей Locations и Tariffs (OCPI
// 2.2.1; в OICP 2.3 те же величины приезжают в `EVSEDataRecord`,
// `EVSEStatusRecord` и `PricingProductData`). Адаптер протокола приводит
// сообщение хаба к типам этого файла, а дальше каталог один на все протоколы —
// как и требует ТЗ («ядро шлюза не зависит от протокола»).
//
// Три правила приёма:
//
//   * **Пропавшее помечается, а не удаляется.** Журнал живёт десять лет, и
//     сеанс прошлого года должен уметь назвать станцию, на которой он был.
//   * **Пустая полная выгрузка не принимается.** Пустой ответ хаба почти
//     всегда его сбой, а не «у CPO кончились станции»; снести по нему каталог
//     значит остаться без карты из-за чужой пятисотки.
//   * **Непонятный тариф не кладётся вовсе.** Станция без годного тарифа
//     честно считается станцией без тарифа (`TARIFF_UNKNOWN`), и старт на ней
//     запрещён. Хранить непонятный тариф — обещать расчёт, которого не будет.

import type {
  Prisma,
  PrismaClient,
  RoamingEvse,
  RoamingLocation,
  RoamingParty,
  RoamingTariff,
} from "@prisma/client";

import { assertHubRoamingOpen } from "@/lib/exchange/gates";
import { prisma } from "@/lib/prisma";

import {
  type CpoTariff,
  type PriceComponent,
  type PriceComponentType,
  type TariffElement,
  type TariffRestrictions,
  TariffUnknownError,
} from "./tariff";

type Db = PrismaClient | Prisma.TransactionClient;
type Env = Record<string, string | undefined>;

/** Тариф пришёл в форме, по которой считать нельзя. В каталог он не ложится. */
export class TariffNotUnderstoodError extends Error {}

/** Станция или точка, которой каталог не знает. */
export class UnknownEvseError extends Error {}

/**
 * У разъёмов точки действуют разные тарифы, а сообщение назвало только точку.
 * Выбрать за оператора нельзя: это деньги водителя, и разбирают такое люди.
 */
export class TariffAmbiguousError extends Error {}

export const EVSE_STATUSES = [
  "AVAILABLE",
  "OCCUPIED",
  "RESERVED",
  "OUTOFSERVICE",
  "UNKNOWN",
] as const;

export type EvseStatus = (typeof EVSE_STATUSES)[number];

export type CatalogueParty = {
  hubId: string;
  countryCode: string;
  partyId: string;
  role: string;
  name: string;
  website?: string | null;
  status?: string;
  statusAt?: Date | null;
};

export type CatalogueConnector = {
  connectorId: string;
  standard: string;
  format: string;
  powerType: string;
  maxPowerKw?: number | null;
  maxVoltage?: number | null;
  maxAmperage?: number | null;
  /** Идентификаторы тарифов CPO в порядке предпочтения, как в OCPI. */
  tariffIds?: readonly string[];
};

export type CatalogueEvse = {
  evseId: string;
  status?: string;
  statusAt?: Date | null;
  maxPowerKw?: number | null;
  floorLevel?: string | null;
  capabilities?: readonly string[];
  connectors: readonly CatalogueConnector[];
};

export type CatalogueLocation = {
  locationId: string;
  name?: string | null;
  address: string;
  city: string;
  postalCode?: string | null;
  countryCode: string;
  latitude: number;
  longitude: number;
  /** Часовой пояс станции (IANA) — по нему считаются ограничения тарифа. */
  timeZone: string;
  openingHours?: unknown;
  photos?: readonly string[];
  evses: readonly CatalogueEvse[];
};

export type CatalogueTariffInput = {
  hubId: string;
  tariffId: string;
  currency: string;
  timeZone?: string;
  elements: unknown;
  validFrom?: Date | null;
  validTo?: Date | null;
};

const CURRENCY_RE = /^[A-Z]{3}$/;
const COMPONENT_TYPES: readonly PriceComponentType[] = [
  "ENERGY",
  "TIME",
  "PARKING_TIME",
  "FLAT",
];

function partyKeyOf(party: CatalogueParty): string {
  return `${party.countryCode}-${party.partyId}`;
}

function knownTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

function asRecord(value: unknown, what: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TariffNotUnderstoodError(`${what}: ожидался объект`);
  }
  return value as Record<string, unknown>;
}

function finiteNumber(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new TariffNotUnderstoodError(`${what}: ожидалось число, пришло ${typeof value}`);
  }
  return value;
}

function parseComponent(raw: unknown, index: number): PriceComponent {
  const record = asRecord(raw, `составляющая ${index}`);
  const type = record.type;
  if (typeof type !== "string" || !COMPONENT_TYPES.includes(type as PriceComponentType)) {
    throw new TariffNotUnderstoodError(`Неизвестная размерность тарифа: ${String(type)}`);
  }
  const component: PriceComponent = {
    type: type as PriceComponentType,
    price: finiteNumber(record.price, `цена составляющей ${index}`),
    // Ставку НДС своей не подставляем никогда — то же правило, что в чеках.
    vat: record.vat === undefined || record.vat === null ? null : finiteNumber(record.vat, "НДС"),
  };
  if (record.stepSize !== undefined && record.stepSize !== null) {
    component.stepSize = finiteNumber(record.stepSize, "шаг тарификации");
  }
  return component;
}

function parseElement(raw: unknown, index: number): TariffElement {
  const record = asRecord(raw, `элемент ${index}`);
  const components = record.priceComponents;
  if (!Array.isArray(components) || components.length === 0) {
    throw new TariffNotUnderstoodError(`Элемент ${index} без составляющих цены`);
  }
  const element: TariffElement = {
    priceComponents: components.map((component, i) => parseComponent(component, i)),
  };
  if (record.restrictions !== undefined && record.restrictions !== null) {
    element.restrictions = asRecord(
      record.restrictions,
      `ограничения элемента ${index}`,
    ) as TariffRestrictions;
  }
  return element;
}

/**
 * Привести тариф CPO к форме движка (`CpoTariff`). Это единственная дверь, через
 * которую тариф попадает в каталог: что не разобралось, то не хранится.
 */
export function parseCpoTariff(input: {
  tariffId: string;
  currency: string;
  timeZone?: string;
  elements: unknown;
}): CpoTariff {
  if (!CURRENCY_RE.test(input.currency ?? "")) {
    throw new TariffNotUnderstoodError(`Валюта не по ISO 4217: ${String(input.currency)}`);
  }
  const timeZone = input.timeZone?.trim() ?? "";
  if (!timeZone || !knownTimeZone(timeZone)) {
    throw new TariffNotUnderstoodError(`Неизвестный часовой пояс станции: ${timeZone}`);
  }
  return {
    id: input.tariffId,
    currency: input.currency,
    timeZone,
    elements: parseTariffElements(input.elements),
  };
}

/** Элементы тарифа без привязки к поясу: проверка формы, а не места. */
export function parseTariffElements(elements: unknown): TariffElement[] {
  if (!Array.isArray(elements) || elements.length === 0) {
    throw new TariffNotUnderstoodError("Тариф без элементов");
  }
  return elements.map((element, index) => parseElement(element, index));
}

/**
 * Кеш сторон одного прогона выгрузки. Сторон в выгрузке десятки, станций —
 * миллион, и без кеша строка стороны запрашивалась заново на каждую станцию:
 * одно лишнее обращение к базе из шести. Заодно это снимает соперничество —
 * параллельный приём упирался бы в `upsert` одной и той же стороны из
 * нескольких мест сразу.
 */
export type PartyCache = Map<string, RoamingParty>;

export function partyCacheKey(party: CatalogueParty): string {
  return [party.hubId, party.countryCode, party.partyId, party.role].join("|");
}

export async function upsertParty(
  party: CatalogueParty,
  env: Env = process.env,
  db: Db = prisma,
  cache?: PartyCache,
): Promise<RoamingParty> {
  assertHubRoamingOpen(env);

  const cached = cache?.get(partyCacheKey(party));
  if (cached) return cached;

  const where = {
    hubId_countryCode_partyId_role: {
      hubId: party.hubId,
      countryCode: party.countryCode,
      partyId: party.partyId,
      role: party.role,
    },
  };
  const fields = {
    name: party.name,
    website: party.website ?? null,
    status: party.status ?? "UNKNOWN",
    statusAt: party.statusAt ?? null,
  };

  const row = await db.roamingParty.upsert({
    where,
    create: {
      hubId: party.hubId,
      countryCode: party.countryCode,
      partyId: party.partyId,
      role: party.role,
      ...fields,
    },
    update: fields,
  });
  cache?.set(partyCacheKey(party), row);
  return row;
}

async function upsertEvseTree(
  db: Db,
  hubId: string,
  locationRowId: string,
  evses: readonly CatalogueEvse[],
  seenAt: Date,
  sweep: boolean,
): Promise<void> {
  for (const evse of evses) {
    const status = (evse.status ?? "UNKNOWN") as EvseStatus;
    if (!EVSE_STATUSES.includes(status)) {
      throw new UnknownEvseError(`Неизвестный статус точки: ${String(evse.status)}`);
    }

    const fields = {
      locationRowId,
      status,
      statusAt: evse.statusAt ?? seenAt,
      maxPowerKw: evse.maxPowerKw ?? null,
      floorLevel: evse.floorLevel ?? null,
      capabilities: [...(evse.capabilities ?? [])],
      lastSeenAt: seenAt,
      removedAt: null,
    };
    const row = await db.roamingEvse.upsert({
      where: { hubId_evseId: { hubId, evseId: evse.evseId } },
      create: { hubId, evseId: evse.evseId, ...fields },
      update: fields,
    });

    for (const connector of evse.connectors) {
      const connectorFields = {
        standard: connector.standard,
        format: connector.format,
        powerType: connector.powerType,
        maxPowerKw: connector.maxPowerKw ?? null,
        maxVoltage: connector.maxVoltage ?? null,
        maxAmperage: connector.maxAmperage ?? null,
        tariffIds: [...(connector.tariffIds ?? [])],
        lastSeenAt: seenAt,
        removedAt: null,
      };
      await db.roamingConnector.upsert({
        where: {
          evseRowId_connectorId: { evseRowId: row.id, connectorId: connector.connectorId },
        },
        create: { evseRowId: row.id, connectorId: connector.connectorId, ...connectorFields },
        update: connectorFields,
      });
    }

    // Разъём, которого в этой выгрузке нет, помечается снятым.
    await db.roamingConnector.updateMany({
      where: {
        evseRowId: row.id,
        connectorId: { notIn: evse.connectors.map((c) => c.connectorId) },
        removedAt: null,
      },
      data: { removedAt: seenAt },
    });
  }

  if (!sweep) return;
  await db.roamingEvse.updateMany({
    where: {
      locationRowId,
      evseId: { notIn: evses.map((e) => e.evseId) },
      removedAt: null,
    },
    data: { removedAt: seenAt },
  });
}

/**
 * `sweepEvses: false` — приём станции **частью** выгрузки. Точки одной станции
 * лежат в потоке каталога не подряд, поэтому вторая пачка сняла бы точки
 * первой; при таком приёме точки подметает один проход в конце прогона
 * (`sweepCatalogue`) по тому же признаку `lastSeenAt`.
 */
export type UpsertLocationOptions = { sweepEvses?: boolean; partyCache?: PartyCache };

export async function upsertLocation(
  input: { hubId: string; party: CatalogueParty; location: CatalogueLocation },
  env: Env = process.env,
  db: Db = prisma,
  options: UpsertLocationOptions = {},
): Promise<RoamingLocation> {
  assertHubRoamingOpen(env);

  const { hubId, location } = input;
  if (!knownTimeZone(location.timeZone)) {
    throw new TariffNotUnderstoodError(
      `Станция передала неизвестный часовой пояс: ${location.timeZone}`,
    );
  }

  const party = await upsertParty(input.party, env, db, options.partyCache);
  const seenAt = new Date();

  const fields = {
    partyRowId: party.id,
    name: location.name ?? null,
    address: location.address,
    city: location.city,
    postalCode: location.postalCode ?? null,
    countryCode: location.countryCode,
    latitude: location.latitude,
    longitude: location.longitude,
    timeZone: location.timeZone,
    openingHours: (location.openingHours ?? null) as Prisma.InputJsonValue,
    photos: [...(location.photos ?? [])],
    lastSeenAt: seenAt,
    removedAt: null,
  };

  const row = await db.roamingLocation.upsert({
    where: { hubId_locationId: { hubId, locationId: location.locationId } },
    create: { hubId, locationId: location.locationId, ...fields },
    update: fields,
  });

  await upsertEvseTree(db, hubId, row.id, location.evses, seenAt, options.sweepEvses ?? true);
  return row;
}

export type SyncResult = { upserted: number; removed: number; restored: number };

/**
 * Полная синхронизация станций одной стороны — суточный pull из требований ТЗ.
 * Пустую выгрузку не принимает: по ней пришлось бы снять весь каталог.
 */
export async function syncLocations(
  input: { hubId: string; party: CatalogueParty; locations: readonly CatalogueLocation[] },
  env: Env = process.env,
  db: Db = prisma,
): Promise<SyncResult> {
  assertHubRoamingOpen(env);

  if (input.locations.length === 0) {
    throw new Error(
      `Полная выгрузка станций ${partyKeyOf(input.party)} пуста — каталог по ней не меняется`,
    );
  }

  const ids = input.locations.map((location) => location.locationId);
  const wereRemoved = await db.roamingLocation.count({
    where: { hubId: input.hubId, locationId: { in: ids }, removedAt: { not: null } },
  });

  const partyRow = await upsertParty(input.party, env, db);
  for (const location of input.locations) {
    await upsertLocation({ hubId: input.hubId, party: input.party, location }, env, db);
  }

  // Уборка — только по станциям этой стороны. Без фильтра по стороне выгрузка
  // второго оператора снимала станции первого, и на настоящем Hubject, где
  // операторов сотни, в каталоге оставался бы последний.
  const removed = await db.roamingLocation.updateMany({
    where: {
      hubId: input.hubId,
      partyRowId: partyRow.id,
      locationId: { notIn: ids },
      removedAt: null,
    },
    data: { removedAt: new Date() },
  });

  return { upserted: input.locations.length, removed: removed.count, restored: wereRemoved };
}

/**
 * Сколько станций пачки принято одновременно. Пул соединений Prisma конечен
 * (`2 × ядра + 1` по умолчанию), и тысяча одновременных записей дала бы очередь
 * в пуле вместо скорости. Восемь заведомо меньше пула на любой машине и даёт
 * основной выигрыш: приём шёл по строке за раз и упирался не в Postgres, а в
 * ожидание ответа.
 */
const BATCH_CONCURRENCY = 8;

export type CatalogueBatchResult = { locations: number; evses: number };

/**
 * Приём пачки станций одной стороны. Внутри станции всё по-прежнему
 * последовательно — точка, её разъёмы, уборка её разъёмов, — а разные станции
 * идут одновременно: общей строки у них нет ни одной, кроме строки стороны, а
 * она берётся из кеша прогона.
 *
 * Пачка группируется по `locationId` до записи: две записи одного двора ушли бы
 * иначе в два одновременных `upsert` одной строки и получили бы гонку
 * уникального ключа.
 */
export async function applyCatalogueBatch(
  input: { hubId: string; party: CatalogueParty; locations: readonly CatalogueLocation[] },
  env: Env = process.env,
  db: Db = prisma,
  options: UpsertLocationOptions = {},
): Promise<CatalogueBatchResult> {
  assertHubRoamingOpen(env);

  const merged = new Map<string, CatalogueLocation>();
  for (const location of input.locations) {
    const seen = merged.get(location.locationId);
    if (!seen) {
      merged.set(location.locationId, location);
      continue;
    }
    merged.set(location.locationId, {
      ...seen,
      evses: [...seen.evses, ...location.evses],
    });
  }

  // Сторона заводится до параллельной части, и это про число обращений, а не
  // про гонку: саму гонку Postgres разрешил бы сам (`upsert` по уникальному
  // ключу — это `ON CONFLICT DO UPDATE`), но восемь работников с пустым кешем
  // сходили бы за одной и той же строкой восемь раз на каждую пачку. Тестом это
  // не ловится: поведение от такой правки не меняется, меняется счёт запросов.
  const party = await upsertParty(input.party, env, db, options.partyCache);
  const cache: PartyCache = options.partyCache ?? new Map();
  cache.set(partyCacheKey(input.party), party);

  const queue = [...merged.values()];
  let next = 0;
  let evses = 0;

  const workers = Array.from({ length: Math.min(BATCH_CONCURRENCY, queue.length) }, async () => {
    for (;;) {
      const index = next;
      next += 1;
      const location = queue[index];
      if (!location) return;
      await upsertLocation({ hubId: input.hubId, party: input.party, location }, env, db, {
        ...options,
        partyCache: cache,
      });
      evses += location.evses.length;
    }
  });
  await Promise.all(workers);

  return { locations: queue.length, evses };
}

/** Что сняла уборка после полного прогона выгрузки. */
export type CatalogueSweep = { locations: number; evses: number; connectors: number };

/**
 * Уборка после **полного** прогона потоковой выгрузки: всё, чего прогон не
 * подтвердил, помечается снятым. Признак — `lastSeenAt` раньше начала прогона:
 * приём частями не знает заранее, какие станции придут, и список
 * идентификаторов, как у `syncLocations`, пришлось бы держать в памяти целиком
 * — ровно тот гигабайт, от которого уходит поток.
 *
 * **Зовётся только после полного потока и не с нуля записей.** Оборванная
 * выгрузка каталог не сокращает: хаб мог оборваться на первом операторе, и
 * уборка по такому прогону сняла бы всё остальное.
 */
export async function sweepCatalogue(
  input: { hubId: string; since: Date },
  env: Env = process.env,
  db: Db = prisma,
): Promise<CatalogueSweep> {
  assertHubRoamingOpen(env);

  const at = new Date();
  const scope = { lastSeenAt: { lt: input.since }, removedAt: null };

  const connectors = await db.roamingConnector.updateMany({
    where: { evse: { hubId: input.hubId }, ...scope },
    data: { removedAt: at },
  });
  const evses = await db.roamingEvse.updateMany({
    where: { hubId: input.hubId, ...scope },
    data: { removedAt: at },
  });
  const locations = await db.roamingLocation.updateMany({
    where: { hubId: input.hubId, ...scope },
    data: { removedAt: at },
  });

  return {
    locations: locations.count,
    evses: evses.count,
    connectors: connectors.count,
  };
}

export async function applyEvseStatus(
  input: { hubId: string; evseId: string; status: string; at: Date },
  env: Env = process.env,
  db: Db = prisma,
): Promise<RoamingEvse> {
  assertHubRoamingOpen(env);

  if (!EVSE_STATUSES.includes(input.status as EvseStatus)) {
    throw new UnknownEvseError(`Неизвестный статус точки: ${input.status}`);
  }

  const existing = await db.roamingEvse.findUnique({
    where: { hubId_evseId: { hubId: input.hubId, evseId: input.evseId } },
  });
  if (!existing) {
    // Статус приходит push-сообщением и может обогнать выгрузку станций.
    // Заводить точку по нему нельзя: у неё не будет ни адреса, ни разъёмов, ни
    // тарифа — на карте появится станция, которой некуда вести.
    throw new UnknownEvseError(`Статус неизвестной точки ${input.evseId}: станции нет в каталоге`);
  }

  return db.roamingEvse.update({
    where: { id: existing.id },
    data: { status: input.status, statusAt: input.at },
  });
}

export async function upsertTariff(
  input: CatalogueTariffInput,
  party: CatalogueParty,
  env: Env = process.env,
  options: { fallbackTimeZone?: string } = {},
  db: Db = prisma,
): Promise<RoamingTariff> {
  assertHubRoamingOpen(env);

  // Пояс у тарифа необязателен, и это не послабление, а свойство предмета: в
  // OICP прейскурант принадлежит оператору, а оператор бывает в двух странах
  // сразу. Пояс, по которому считаются ночные ставки, — всегда поясом станции,
  // и его подставляет `readTariffForConnector`. Подставить здесь пояс первой
  // попавшейся станции значило бы посчитать чешский сеанс по словацкому времени
  // (пока это один час разницы, завтра — другой перевод часов).
  const timeZone = input.timeZone ?? options.fallbackTimeZone ?? "";
  if (timeZone && !knownTimeZone(timeZone)) {
    throw new TariffNotUnderstoodError(`Неизвестный часовой пояс тарифа: ${timeZone}`);
  }
  if (!CURRENCY_RE.test(input.currency ?? "")) {
    throw new TariffNotUnderstoodError(`Валюта не по ISO 4217: ${String(input.currency)}`);
  }
  const elements = parseTariffElements(input.elements);

  const partyRow = await upsertParty(party, env, db);
  const fields = {
    partyRowId: partyRow.id,
    currency: input.currency,
    timeZone,
    elements: elements as unknown as Prisma.InputJsonValue,
    validFrom: input.validFrom ?? null,
    validTo: input.validTo ?? null,
    lastSeenAt: new Date(),
    removedAt: null,
  };

  return db.roamingTariff.upsert({
    where: { hubId_tariffId: { hubId: input.hubId, tariffId: input.tariffId } },
    create: { hubId: input.hubId, tariffId: input.tariffId, ...fields },
    update: fields,
  });
}

/**
 * Привязать тарифы CPO к разъёмам точки. В OICP продукты привязаны к точке, а
 * не к разъёму, поэтому список один на все её разъёмы.
 *
 * Точки нет в каталоге — `UnknownEvseError`: цена без станции бесполезна, а
 * заводить станцию по сообщению о ценах нельзя, у неё не будет ни адреса, ни
 * разъёмов.
 */
export async function applyEvsePricing(
  input: { hubId: string; evseId: string; tariffIds: readonly string[] },
  env: Env = process.env,
  db: Db = prisma,
): Promise<number> {
  assertHubRoamingOpen(env);

  const evse = await db.roamingEvse.findUnique({
    where: { hubId_evseId: { hubId: input.hubId, evseId: input.evseId } },
  });
  if (!evse) {
    throw new UnknownEvseError(`Цены неизвестной точки ${input.evseId}: станции нет в каталоге`);
  }

  const updated = await db.roamingConnector.updateMany({
    where: { evseRowId: evse.id, removedAt: null },
    data: { tariffIds: [...input.tariffIds] },
  });
  return updated.count;
}

/**
 * Действующий тариф разъёма в форме движка. Нет тарифа — `TariffUnknownError`, а
 * не ноль: ноль тоже цена, и показать его водителю значит пообещать бесплатную
 * зарядку за чужой счёт.
 */
export async function readTariffForConnector(
  input: { hubId: string; evseId: string; connectorId: string; at?: Date },
  env: Env = process.env,
  db: Db = prisma,
): Promise<CpoTariff> {
  assertHubRoamingOpen(env);

  const evse = await db.roamingEvse.findUnique({
    where: { hubId_evseId: { hubId: input.hubId, evseId: input.evseId } },
    include: { location: true },
  });
  if (!evse) {
    throw new UnknownEvseError(`Точки ${input.evseId} нет в каталоге`);
  }

  const connector = await db.roamingConnector.findUnique({
    where: { evseRowId_connectorId: { evseRowId: evse.id, connectorId: input.connectorId } },
  });
  if (!connector || connector.removedAt) {
    throw new TariffUnknownError(
      `Разъём ${input.connectorId} точки ${input.evseId} снят или неизвестен`,
    );
  }

  const at = input.at ?? new Date();
  for (const tariffId of connector.tariffIds) {
    const row = await db.roamingTariff.findUnique({
      where: { hubId_tariffId: { hubId: input.hubId, tariffId } },
    });
    if (!row || row.removedAt) continue;
    if (row.validFrom && row.validFrom > at) continue;
    if (row.validTo && row.validTo < at) continue;

    return parseCpoTariff({
      tariffId: row.tariffId,
      currency: row.currency,
      timeZone: row.timeZone || evse.location.timeZone,
      elements: row.elements,
    });
  }

  throw new TariffUnknownError(
    `У разъёма ${input.connectorId} точки ${input.evseId} нет действующего тарифа`,
  );
}

/**
 * Действующий тариф **точки** — для итоговой записи, в которой разъёма нет
 * вовсе: в OICP CDR называет только `EvseID`.
 *
 * Отвечает, только если тариф у всех неснятых разъёмов точки один. Разные —
 * `TariffAmbiguousError`: взять первый попавшийся значит посчитать итог наугад,
 * а по этому итогу списывают деньги.
 */
export async function readTariffForEvse(
  input: { hubId: string; evseId: string; at?: Date },
  env: Env = process.env,
  db: Db = prisma,
): Promise<CpoTariff> {
  assertHubRoamingOpen(env);

  const evse = await db.roamingEvse.findUnique({
    where: { hubId_evseId: { hubId: input.hubId, evseId: input.evseId } },
    include: { location: true, connectors: true },
  });
  if (!evse) {
    throw new UnknownEvseError(`Точки ${input.evseId} нет в каталоге`);
  }

  const at = input.at ?? new Date();
  const found = new Map<string, CpoTariff>();

  for (const connector of evse.connectors) {
    if (connector.removedAt) continue;
    for (const tariffId of connector.tariffIds) {
      if (found.has(tariffId)) continue;
      const row = await db.roamingTariff.findUnique({
        where: { hubId_tariffId: { hubId: input.hubId, tariffId } },
      });
      if (!row || row.removedAt) continue;
      if (row.validFrom && row.validFrom > at) continue;
      if (row.validTo && row.validTo < at) continue;

      found.set(
        tariffId,
        parseCpoTariff({
          tariffId: row.tariffId,
          currency: row.currency,
          timeZone: row.timeZone || evse.location.timeZone,
          elements: row.elements,
        }),
      );
    }
  }

  if (found.size === 1) return [...found.values()][0];
  if (found.size === 0) {
    throw new TariffUnknownError(`У точки ${input.evseId} нет действующего тарифа`);
  }
  throw new TariffAmbiguousError(
    `У разъёмов точки ${input.evseId} разные тарифы (${[...found.keys()].join(", ")}): ` +
      "итог называет только точку, и выбрать тариф за оператора нельзя",
  );
}
