// `EVSEDataRecord` → станции каталога.
//
// В OICP станции нет: запись описывает одну точку (EVSE) с плоским списком
// разъёмов, а дворы, парковки и подъезды протокол не знает. Станция собирается
// здесь:
//
//   * есть `ChargingPoolID` — он и есть станция (`pool:<id>`);
//   * нет — оператор плюс нормализованный адрес (`addr:<16 знаков sha256>`).
//     Координаты в ключ не входят намеренно: шестой знак у двух точек одного
//     двора различается почти всегда, и станция развалилась бы на две.
//
// Точку, о которой нельзя сказать правду — где она, в какой стране и по какому
// времени считать тариф, — в каталог не кладём вовсе: она попадает в `skipped`
// с причиной. Пустая карта честнее карты, ведущей не туда.

import { createHash } from "node:crypto";

import type {
  CatalogueEvse,
  CatalogueLocation,
  CatalogueParty,
  EvseStatus,
} from "../catalogue";
import { connectorsFrom } from "./plugs";
import { PlaceUnknownError, alpha2Of, timeZoneOf } from "./places";
import type { OicpEvseDataRecord, OicpEvseStatusRecord, OicpGeoCoordinates } from "./types";

/** Оператор в форме `SK*ABC`, `SK-ABC` или `SKABC`. */
const OPERATOR_RE = /^([A-Za-z]{2})[*-]?([A-Za-z0-9]{3})$/;

export type CatalogueGroup = {
  party: CatalogueParty;
  locations: CatalogueLocation[];
};

export type SkippedEvse = { evseId: string; reason: string };

export type CatalogueResult = {
  groups: CatalogueGroup[];
  skipped: SkippedEvse[];
  /** Названия разъёмов, которых нет в таблице: разъём принят как `UNKNOWN`. */
  unknownPlugs: { evseId: string; plugs: string[] }[];
};

class RecordUnusableError extends Error {}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function knownTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

function coordinate(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Number(value.trim().replace(",", "."));
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function coordinatesOf(geo: OicpGeoCoordinates | undefined): { lat: number; lon: number } {
  let lat = coordinate(geo?.DecimalDegree?.Latitude);
  let lon = coordinate(geo?.DecimalDegree?.Longitude);

  if ((lat === null || lon === null) && text(geo?.Google?.Coordinates)) {
    const parts = text(geo?.Google?.Coordinates).split(/\s+/);
    lat = coordinate(parts[0]);
    lon = coordinate(parts[1]);
  }

  if (lat === null || lon === null) {
    throw new RecordUnusableError("нет координат: на карте точку поставить некуда");
  }
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) {
    throw new RecordUnusableError(`координаты вне допустимого: ${lat}, ${lon}`);
  }
  return { lat, lon };
}

function nameOf(record: OicpEvseDataRecord): string | null {
  const names = record.ChargingStationNames ?? [];
  const english = names.find((item) => text(item.lang).toLowerCase() === "en" && text(item.value));
  const first = names.find((item) => text(item.value));
  return text(english?.value) || text(first?.value) || null;
}

/** `AuthenticationModes` OICP → возможности OCPI, только однозначные. */
function capabilitiesOf(record: OicpEvseDataRecord): string[] {
  const modes = (record.AuthenticationModes ?? []).map((mode) => text(mode).toLowerCase());
  const capabilities: string[] = [];
  if (modes.some((mode) => mode.startsWith("nfc rfid"))) capabilities.push("RFID_READER");
  if (modes.includes("remote")) capabilities.push("REMOTE_START_STOP_CAPABLE");
  return capabilities;
}

function partyOf(record: OicpEvseDataRecord, hubId: string): CatalogueParty {
  const operator = text(record.OperatorID);
  const match = OPERATOR_RE.exec(operator);
  if (!match) {
    // Телефонная форма (`+421*822`) страны не называет, а назвать сторону
    // страной «по коду города» значит сочинить её подсудность.
    throw new RecordUnusableError(
      operator
        ? `оператор ${operator} не в форме «страна*три знака»`
        : "нет OperatorID: сторону назвать нечем",
    );
  }
  return {
    hubId,
    countryCode: match[1].toUpperCase(),
    partyId: match[2].toUpperCase(),
    role: "CPO",
    name: text(record.OperatorName) || `${match[1].toUpperCase()}*${match[2].toUpperCase()}`,
    // О связи стороны с хабом выгрузка станций не говорит ничего. В OICP нет
    // модуля Hub Client Info: перечень CPO — это и есть множество операторов,
    // встреченных в выгрузке, а их состояние остаётся неизвестным.
    status: "UNKNOWN",
  };
}

function addressOf(record: OicpEvseDataRecord): {
  street: string;
  city: string;
  postalCode: string | null;
  countryCode: string;
  timeZone: string;
} {
  const address = record.Address ?? {};
  const city = text(address.City);
  const street = [text(address.Street), text(address.HouseNum)].filter(Boolean).join(" ");
  if (!city) throw new RecordUnusableError("нет города");
  if (!street) throw new RecordUnusableError("нет улицы");

  let countryCode: string;
  try {
    countryCode = alpha2Of(text(address.Country));
  } catch (error) {
    if (error instanceof PlaceUnknownError) throw new RecordUnusableError(error.message);
    throw error;
  }

  const given = text(address.Timezone);
  if (given) {
    if (!knownTimeZone(given)) {
      throw new RecordUnusableError(`часовой пояс ${given} система не знает`);
    }
    return { street, city, postalCode: text(address.PostalCode) || null, countryCode, timeZone: given };
  }

  try {
    return {
      street,
      city,
      postalCode: text(address.PostalCode) || null,
      countryCode,
      timeZone: timeZoneOf(countryCode),
    };
  } catch (error) {
    if (error instanceof PlaceUnknownError) throw new RecordUnusableError(error.message);
    throw error;
  }
}

function locationKeyOf(record: OicpEvseDataRecord, operator: string, street: string, city: string): string {
  const pool = text(record.ChargingPoolID);
  if (pool) return `pool:${pool}`;
  const parts = [
    operator,
    text(record.Address?.Country).toUpperCase(),
    city.toLowerCase(),
    street.toLowerCase(),
    text(record.Address?.PostalCode),
  ].join("|");
  return `addr:${createHash("sha256").update(parts).digest("hex").slice(0, 16)}`;
}

/**
 * Привести выгрузку точек к станциям каталога, по стороне на группу: именно в
 * таком виде их принимает `syncLocations`, у которого полная выгрузка — всегда
 * выгрузка одной стороны.
 */
export function toCatalogue(
  records: readonly OicpEvseDataRecord[],
  options: { hubId: string },
): CatalogueResult {
  const groups = new Map<string, { party: CatalogueParty; locations: Map<string, CatalogueLocation> }>();
  const skipped: SkippedEvse[] = [];
  const unknownPlugs: { evseId: string; plugs: string[] }[] = [];

  for (const record of records) {
    const evseId = text(record.EvseID);
    try {
      if (!evseId) throw new RecordUnusableError("нет EvseID");
      const party = partyOf(record, options.hubId);
      const address = addressOf(record);
      const { lat, lon } = coordinatesOf(record.GeoCoordinates);
      const connectors = connectorsFrom(record.Plugs, record.ChargingFacilities);
      if (connectors.unknownPlugs.length > 0) {
        unknownPlugs.push({ evseId, plugs: connectors.unknownPlugs });
      }

      const evse: CatalogueEvse = {
        evseId,
        maxPowerKw: connectors.maxPowerKw,
        floorLevel: text(record.Address?.Floor) || null,
        capabilities: capabilitiesOf(record),
        connectors: connectors.connectors,
      };

      const partyKey = `${party.countryCode}-${party.partyId}`;
      let group = groups.get(partyKey);
      if (!group) {
        group = { party, locations: new Map() };
        groups.set(partyKey, group);
      }

      const operator = `${party.countryCode}*${party.partyId}`;
      const locationId = locationKeyOf(record, operator, address.street, address.city);
      const existing = group.locations.get(locationId);
      if (existing) {
        (existing.evses as CatalogueEvse[]).push(evse);
        continue;
      }

      group.locations.set(locationId, {
        locationId,
        name: nameOf(record),
        address: address.street,
        city: address.city,
        postalCode: address.postalCode,
        countryCode: address.countryCode,
        latitude: lat,
        longitude: lon,
        timeZone: address.timeZone,
        openingHours: record.OpeningTimes ?? (record.IsOpen24Hours ? { twentyFourSeven: true } : null),
        photos: [],
        evses: [evse],
      });
    } catch (error) {
      if (error instanceof RecordUnusableError) {
        skipped.push({ evseId: evseId || "<без EvseID>", reason: error.message });
        continue;
      }
      throw error;
    }
  }

  return {
    groups: [...groups.values()].map((group) => ({
      party: group.party,
      locations: [...group.locations.values()],
    })),
    skipped,
    unknownPlugs,
  };
}

const STATUSES: Readonly<Record<string, EvseStatus>> = {
  available: "AVAILABLE",
  occupied: "OCCUPIED",
  reserved: "RESERVED",
  outofservice: "OUTOFSERVICE",
  unknown: "UNKNOWN",
};

export type StatusUpdate = {
  evseId: string;
  status: EvseStatus;
  /** Чем именно состояние неизвестно — для журнала и разбора. */
  note?: string;
};

/**
 * `EVSEStatusRecord` → состояние точки. `EvseNotFound` — это ответ о хабе, а не
 * о зарядной точке: ни «свободна», ни «не работает» не были бы правдой, поэтому
 * `UNKNOWN` с пояснением. Из каталога точка не убирается — убирает только
 * полная выгрузка.
 */
export function statusOf(record: OicpEvseStatusRecord): StatusUpdate {
  const evseId = text(record.EvseID);
  if (!evseId) throw new Error("Состояние без EvseID: о какой точке речь, неизвестно");

  const raw = text(record.EvseStatus);
  const status = STATUSES[raw.toLowerCase()];
  if (status) return { evseId, status };

  if (raw.toLowerCase() === "evsenotfound") {
    return { evseId, status: "UNKNOWN", note: "хаб такой точки не знает" };
  }
  return { evseId, status: "UNKNOWN", note: `незнакомое состояние: ${raw || "<пусто>"}` };
}
