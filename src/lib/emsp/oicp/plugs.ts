// Разъёмы точки OICP: названия словами → стандарт, форма и род тока ядра.
//
// Протокол даёт список названий (`Plugs`) и отдельно список записей о мощности
// (`ChargingFacilities`). Ни номеров, ни связи между этими двумя списками нет,
// поэтому:
//
//   * номер разъёма — его место в списке (порядок приходит от CPO и повторяется
//     от выгрузки к выгрузке);
//   * мощность разъёма — запись своего рода тока, а при неразличимости — запись
//     с наибольшей мощностью;
//   * название, которого нет в таблице, даёт разъём со стандартом `UNKNOWN`.
//     Выбрасывать его нельзя: водитель стоит перед настоящей розеткой, и
//     точка без разъёмов на карте хуже, чем разъём без имени. Придумывать ему
//     стандарт — тоже: «Tesla Connector» в Европе и в Америке разный.

import type { CatalogueConnector } from "../catalogue";
import type { OicpChargingFacility } from "./types";

type Mapped = { standard: string; format: "SOCKET" | "CABLE"; current?: "AC" | "DC" };

/** Названия разъёмов OICP 2.3 → стандарты OCPI. */
const PLUGS: Readonly<Record<string, Mapped>> = {
  "type 1 connector (cable attached)": { standard: "IEC_62196_T1", format: "CABLE", current: "AC" },
  "type 2 outlet": { standard: "IEC_62196_T2", format: "SOCKET", current: "AC" },
  "type 2 connector (cable attached)": {
    standard: "IEC_62196_T2",
    format: "CABLE",
    current: "AC",
  },
  "type 3 outlet": { standard: "IEC_62196_T3C", format: "SOCKET", current: "AC" },
  "ccs combo 1 plug (cable attached)": {
    standard: "IEC_62196_T1_COMBO",
    format: "CABLE",
    current: "DC",
  },
  "ccs combo 2 plug (cable attached)": {
    standard: "IEC_62196_T2_COMBO",
    format: "CABLE",
    current: "DC",
  },
  chademo: { standard: "CHADEMO", format: "CABLE", current: "DC" },
  "type e french standard": { standard: "DOMESTIC_E", format: "SOCKET", current: "AC" },
  "type f schuko": { standard: "DOMESTIC_F", format: "SOCKET", current: "AC" },
  "type g british standard": { standard: "DOMESTIC_G", format: "SOCKET", current: "AC" },
  "type j swiss standard": { standard: "DOMESTIC_J", format: "SOCKET", current: "AC" },
  "nema 5-20": { standard: "DOMESTIC_B", format: "SOCKET", current: "AC" },
  // В имени стандарта стоит `_16`, но настоящий ток разъёма — `Amperage` из
  // записи о мощности, и он кладётся в `maxAmperage`.
  "iec 60309 single phase": { standard: "IEC_60309_2_single_16", format: "SOCKET", current: "AC" },
  "iec 60309 three phase": { standard: "IEC_60309_2_three_16", format: "SOCKET", current: "AC" },
};

/**
 * Стандарты, которые вообще могут приехать из каталога. Экран фильтров берёт
 * список отсюда, а не держит свой: разойдись они — водитель фильтровал бы по
 * разъёму, которого в базе не бывает, и получал бы пустую карту при полной.
 * `UNKNOWN` в список входит: незнакомое название даёт разъём со стандартом
 * `UNKNOWN`, и такие точки на карте есть.
 */
export const PLUG_STANDARDS: readonly string[] = [
  ...new Set(Object.values(PLUGS).map((p) => p.standard)),
  "UNKNOWN",
];

function positive(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function wholePositive(value: unknown): number | null {
  const number = positive(value);
  return number === null ? null : Math.round(number);
}

function currentOf(facility: OicpChargingFacility): "AC" | "DC" | null {
  const type = facility.PowerType;
  if (type === "DC") return "DC";
  if (type === "AC_1_PHASE" || type === "AC_3_PHASE") return "AC";
  return null;
}

function strongest(
  facilities: readonly OicpChargingFacility[],
): OicpChargingFacility | undefined {
  return facilities.reduce<OicpChargingFacility | undefined>((best, facility) => {
    if (!best) return facility;
    return (positive(facility.Power) ?? 0) > (positive(best.Power) ?? 0) ? facility : best;
  }, undefined);
}

export type ConnectorsResult = {
  connectors: CatalogueConnector[];
  /** Названия, которых нет в таблице: видно в отчёте о выгрузке. */
  unknownPlugs: string[];
  /** Наибольшая мощность точки по её записям, `null` — записей нет. */
  maxPowerKw: number | null;
};

/**
 * Разъёмы точки по её `Plugs` и `ChargingFacilities`.
 */
export function connectorsFrom(
  plugs: readonly string[] | undefined,
  facilities: readonly OicpChargingFacility[] | undefined,
): ConnectorsResult {
  const list = facilities ?? [];
  const unknownPlugs: string[] = [];
  const connectors: CatalogueConnector[] = [];

  const maxPowerKw = list.reduce<number | null>((max, facility) => {
    const power = positive(facility.Power);
    if (power === null) return max;
    return max === null || power > max ? power : max;
  }, null);

  (plugs ?? []).forEach((plug, index) => {
    const key = (plug ?? "").trim().toLowerCase();
    const mapped = PLUGS[key];
    if (!mapped) unknownPlugs.push(plug);

    const byCurrent = mapped?.current
      ? strongest(list.filter((facility) => currentOf(facility) === mapped.current))
      : undefined;
    const facility = byCurrent ?? strongest(list);

    connectors.push({
      connectorId: String(index + 1),
      standard: mapped?.standard ?? "UNKNOWN",
      format: mapped?.format ?? "UNKNOWN",
      powerType:
        typeof facility?.PowerType === "string" && facility.PowerType.trim()
          ? facility.PowerType
          : "UNKNOWN",
      maxPowerKw: positive(facility?.Power),
      maxVoltage: wholePositive(facility?.Voltage),
      maxAmperage: wholePositive(facility?.Amperage),
    });
  });

  return { connectors, unknownPlugs, maxPowerKw };
}
