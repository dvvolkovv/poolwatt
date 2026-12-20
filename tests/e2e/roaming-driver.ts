// Фикстуры восьми экранов водителя (этап 1 единого ТЗ, задача бэклога 1.2.2).
//
// Один помощник на восемь файлов: восемь копий этих строк — это восемь мест,
// где назавтра разойдётся схема.
//
// Всё, что уникально в базе, берёт префикс файла: ник водителя, `party_id`
// стороны, `locationId` станции, `evseId` точки, `sessionId` сеанса, `cdrId`
// записи. `fullyParallel: true` — файлы идут одновременно, и общая станция
// означала бы, что счётчик карты одного файла зависит от уборки другого.
//
// Утверждений здесь нет и быть не должно: это фикстура, а не тест.

import { Prisma, type PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";

import { FIXTURE_PASSWORD } from "./env";

/** Тот же хаб, что у кода: `PRIMARY_HUB_ID` в `src/lib/emsp/hubs.ts`. */
export const HUB = "hubject";

export type RoamingFixture = {
  prefix: string;
  party: { id: string; partyId: string; countryCode: string; name: string };
  driver: { id: string; username: string; password: string };
  /** Второй водитель — им проверяется, что чужой сеанс не виден. */
  other: { id: string; username: string; password: string };
};

export function driverNames(prefix: string) {
  return { driver: `e2e_${prefix}_driver`, other: `e2e_${prefix}_other` };
}

/**
 * `party_id` OCPI — ровно три знака, и он же входит в уникальный ключ стороны.
 * Берётся из префикса, чтобы два файла не делили одну сторону.
 */
export function partyIdOf(prefix: string): string {
  const letters = prefix.replace(/[^a-z]/gi, "").toUpperCase();
  return `${letters}XXX`.slice(0, 3);
}

/**
 * Начало EVSE ID файла. Форма eMI3: страна, сторона, точка. Страна «XE» —
 * заведомо не существующая в ISO: настоящий чужой оператор так не называется,
 * и фикстура не выдаёт себя за живую станцию.
 */
export function evsePrefixOf(prefix: string): string {
  return `XE*${partyIdOf(prefix)}*E`;
}

/** Уборка по префиксу — и перед прогоном, и после него. */
export async function wipeRoaming(db: PrismaClient, prefix: string): Promise<void> {
  const names = driverNames(prefix);
  const evseStart = evsePrefixOf(prefix);

  await db.roamingDispute.deleteMany({
    where: { session: { sessionId: { startsWith: `${prefix}-ses-` } } },
  });
  await db.roamingCdr.deleteMany({ where: { cdrId: { startsWith: `${prefix}-cdr-` } } });
  await db.roamingSession.deleteMany({ where: { sessionId: { startsWith: `${prefix}-ses-` } } });
  await db.roamingConnector.deleteMany({
    where: { evse: { evseId: { startsWith: evseStart } } },
  });
  await db.roamingEvse.deleteMany({ where: { evseId: { startsWith: evseStart } } });
  await db.roamingLocation.deleteMany({ where: { locationId: { startsWith: `${prefix}-loc-` } } });
  await db.roamingTariff.deleteMany({ where: { tariffId: { startsWith: `${prefix}-tariff` } } });
  await db.roamingParty.deleteMany({ where: { hubId: HUB, partyId: partyIdOf(prefix) } });
  await db.user.deleteMany({ where: { username: { in: [names.driver, names.other] } } });
}

/** Два водителя и сторона CPO — с этого начинается любой из восьми файлов. */
export async function makeRoamingBase(
  db: PrismaClient,
  prefix: string,
  countryCode = "SK",
): Promise<RoamingFixture> {
  const names = driverNames(prefix);
  const hash = await bcrypt.hash(FIXTURE_PASSWORD, 10);

  const driver = await db.user.upsert({
    where: { username: names.driver },
    update: { passwordHash: hash },
    create: { username: names.driver, passwordHash: hash },
  });
  const other = await db.user.upsert({
    where: { username: names.other },
    update: { passwordHash: hash },
    create: { username: names.other, passwordHash: hash },
  });

  const party = await db.roamingParty.create({
    data: {
      hubId: HUB,
      countryCode,
      partyId: partyIdOf(prefix),
      role: "CPO",
      name: `E2E ${prefix} Network`,
      status: "CONNECTED",
      statusAt: new Date(),
    },
  });

  return {
    prefix,
    party: { id: party.id, partyId: party.partyId, countryCode, name: party.name },
    driver: { id: driver.id, username: names.driver, password: FIXTURE_PASSWORD },
    other: { id: other.id, username: names.other, password: FIXTURE_PASSWORD },
  };
}

/** Тариф оператора: энергия по цене за кВт·ч, в той форме, что понимает движок. */
export async function makeTariff(
  db: PrismaClient,
  fx: RoamingFixture,
  input: { suffix?: string; price?: number; currency?: string; timeZone?: string } = {},
): Promise<string> {
  const tariffId = `${fx.prefix}-tariff${input.suffix ?? ""}`;
  await db.roamingTariff.create({
    data: {
      hubId: HUB,
      partyRowId: fx.party.id,
      tariffId,
      currency: input.currency ?? "EUR",
      timeZone: input.timeZone ?? "Europe/Bratislava",
      elements: [
        { priceComponents: [{ type: "ENERGY", price: input.price ?? 0.45, stepSize: 1 }] },
      ],
    },
  });
  return tariffId;
}

export type EvseSpec = {
  suffix: string;
  status?: string;
  /** `null` — оператор о статусе не сказал ничего; это отдельное состояние. */
  statusAt?: Date | null;
  maxPowerKw?: number;
  connectors: {
    connectorId: string;
    standard?: string;
    powerType?: string;
    maxPowerKw?: number;
    tariffIds?: string[];
  }[];
};

export type StationRows = {
  id: string;
  locationId: string;
  /** EVSE ID в том же порядке, что и в `evses`. */
  evseIds: string[];
  /**
   * Строки точек — в том же порядке. Нужны сеансу: станцию, её имя и часовой
   * пояс он берёт через `evseRowId`, а без связи чек подписан голым EVSE ID и
   * считает время по UTC.
   */
  evseRowIds: string[];
};

/**
 * Станция с точками. `statusAt` задаётся явно: возраст статуса — величина,
 * которую экраны показывают, и «только что» от «час назад» отличается строкой
 * на экране.
 */
export async function makeStation(
  db: PrismaClient,
  fx: RoamingFixture,
  input: {
    suffix: string;
    city?: string;
    lat?: number;
    lng?: number;
    timeZone?: string;
    open24?: boolean;
    evses: EvseSpec[];
  },
): Promise<StationRows> {
  const locationId = `${fx.prefix}-loc-${input.suffix}`;
  const location = await db.roamingLocation.create({
    data: {
      hubId: HUB,
      partyRowId: fx.party.id,
      locationId,
      name: `E2E ${fx.prefix} station ${input.suffix}`,
      address: `E2E street ${input.suffix}`,
      city: input.city ?? "Bratislava",
      postalCode: "81101",
      countryCode: fx.party.countryCode,
      latitude: new Prisma.Decimal(input.lat ?? 48.15),
      longitude: new Prisma.Decimal(input.lng ?? 17.11),
      timeZone: input.timeZone ?? "Europe/Bratislava",
      openingHours: input.open24 === false ? Prisma.JsonNull : { twentyfourseven: true },
      photos: [],
    },
  });

  const evseIds: string[] = [];
  const evseRowIds: string[] = [];
  for (const evse of input.evses) {
    const evseId = `${evsePrefixOf(fx.prefix)}${evse.suffix}`;
    const row = await db.roamingEvse.create({
      data: {
        hubId: HUB,
        locationRowId: location.id,
        evseId,
        status: evse.status ?? "AVAILABLE",
        statusAt: evse.statusAt === undefined ? new Date() : evse.statusAt,
        maxPowerKw: new Prisma.Decimal(evse.maxPowerKw ?? 22),
        capabilities: [],
      },
    });
    for (const connector of evse.connectors) {
      await db.roamingConnector.create({
        data: {
          evseRowId: row.id,
          connectorId: connector.connectorId,
          standard: connector.standard ?? "IEC_62196_T2",
          format: "SOCKET",
          powerType: connector.powerType ?? "AC_3_PHASE",
          maxPowerKw: new Prisma.Decimal(connector.maxPowerKw ?? 22),
          tariffIds: connector.tariffIds ?? [],
        },
      });
    }
    evseIds.push(evseId);
    evseRowIds.push(row.id);
  }

  return { id: location.id, locationId, evseIds, evseRowIds };
}

export type SessionStatus =
  | "STARTING"
  | "CHARGING"
  | "STOPPING"
  | "COMPLETED"
  | "SETTLED"
  | "PAYMENT_DUE"
  | "FAILED";

/** Сеанс водителя. Станция необязательна: сеанс помнит EVSE ID строкой. */
export async function makeSession(
  db: PrismaClient,
  fx: RoamingFixture,
  input: {
    suffix: string;
    userId?: string;
    status?: SessionStatus;
    evseId?: string;
    evseRowId?: string | null;
    energyKwh?: number;
    runningCost?: number | null;
    holdAmount?: number;
    startedAt?: Date | null;
    lastSeenAt?: Date | null;
    endedAt?: Date | null;
    createdAt?: Date;
    currency?: string;
    quote?: Prisma.InputJsonValue;
  },
): Promise<{ id: string; sessionId: string }> {
  const sessionId = `${fx.prefix}-ses-${input.suffix}`;
  const row = await db.roamingSession.create({
    data: {
      hubId: HUB,
      sessionId,
      partyRowId: fx.party.id,
      evseRowId: input.evseRowId ?? null,
      evseId: input.evseId ?? `${evsePrefixOf(fx.prefix)}0`,
      userId: input.userId ?? fx.driver.id,
      status: input.status ?? "CHARGING",
      currency: input.currency ?? "EUR",
      quote: input.quote ?? { markupTotal: 1.8, total: 11.8 },
      holdAmount: new Prisma.Decimal(input.holdAmount ?? 20),
      energyKwh: new Prisma.Decimal(input.energyKwh ?? 12.5),
      runningCost:
        input.runningCost === null ? null : new Prisma.Decimal(input.runningCost ?? 10),
      startedAt: input.startedAt === undefined ? new Date() : input.startedAt,
      lastSeenAt: input.lastSeenAt === undefined ? new Date() : input.lastSeenAt,
      endedAt: input.endedAt ?? null,
      ...(input.createdAt ? { createdAt: input.createdAt } : {}),
    },
  });
  return { id: row.id, sessionId };
}

/**
 * Итоговая запись оператора. Разбивка обязательна: чек без неё не собирается
 * вовсе (`ReceiptBreakdownMissingError`) — и это нарочно, по такому чеку спор
 * не разобрать.
 */
export async function makeCdr(
  db: PrismaClient,
  fx: RoamingFixture,
  input: {
    suffix: string;
    sessionRowId: string;
    evseId: string;
    energyKwh?: number;
    cpoTotal?: number;
    vatAmount?: number | null;
    currency?: string;
    startedAt?: Date;
    endedAt?: Date;
  },
): Promise<{ cdrId: string }> {
  const cdrId = `${fx.prefix}-cdr-${input.suffix}`;
  const energyKwh = input.energyKwh ?? 22.5;
  const cpoTotal = input.cpoTotal ?? 10;

  await db.roamingCdr.create({
    data: {
      hubId: HUB,
      cdrId,
      sessionRowId: input.sessionRowId,
      evseId: input.evseId,
      currency: input.currency ?? "EUR",
      totalEnergyKwh: new Prisma.Decimal(energyKwh),
      totalTimeSec: 3900,
      totalParkingSec: 0,
      cpoTotal: new Prisma.Decimal(cpoTotal),
      vatAmount: input.vatAmount === null ? null : new Prisma.Decimal(input.vatAmount ?? 2),
      periods: [],
      breakdown: {
        lines: [{ type: "ENERGY", quantity: energyKwh, unitPrice: 0.45, amount: cpoTotal }],
        total: cpoTotal,
      },
      startedAt: input.startedAt ?? new Date("2026-12-18T09:00:00.000Z"),
      endedAt: input.endedAt ?? new Date("2026-12-18T10:05:00.000Z"),
    },
  });

  return { cdrId };
}
