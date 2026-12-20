// Генератор тел хаба — задача 1.2.3 этапа 1 единого ТЗ.
//
// Делает тела OICP в тех формах, что записаны в `docs/integration/oicp-module-spec.md`,
// и размножает их до любого объёма. Три правила, каждое — требование пробы, а
// не вкус:
//
//   * **детерминированность.** Всё выводится из семени и порядкового номера
//     записи, без общего состояния. Случайная выгрузка сделала бы два прогона
//     несравнимыми, а упавшую пробу невоспроизводимой.
//   * **лень.** Миллион записей точек — около гигабайта JSON. Тела отдаются
//     пачками, проба обрабатывает пачку и забывает её. Поэтому запись номер i
//     считается из самого i, а не из предыдущей записи.
//   * **порча по заказу.** Выгрузка из одних исправных записей меряет не то,
//     что бывает: у настоящего CPO попадается запись без координат, без
//     оператора, с незнакомым разъёмом и незнакомым состоянием. Доля порчи —
//     параметр, и проба меряет вместе с приёмом разбор перечня пропущенных.
//
// Тел этого файла не касается ни одна строка приложения: он живёт в
// `testing/`, и сторож `src/lib/ops/roaming-load-harness.test.ts` следит, что
// так и остаётся.

import type { OicpChargeDetailRecord } from "../oicp/types";

export type CataloguePlan = {
  /** Семя: одно семя — одни и те же тела. */
  seed?: number;
  /** Сколько точек в выгрузке. */
  evses: number;
  /** Между сколькими операторами делятся точки. */
  operators?: number;
  /** Сколько точек у одной станции (`ChargingPoolID`). */
  evsesPerPool?: number;
  /** Доля записей, которые каталог обязан отбросить с причиной. */
  spoilRate?: number;
  /** Доля записей с разъёмом, которого нет в таблице. */
  unknownPlugRate?: number;
  /** Доля состояний, которых адаптер не знает. */
  unknownStatusRate?: number;
  /** Сколько записей в одной пачке. */
  batchSize?: number;
};

export type Batch<T> = {
  /** Номер пачки с нуля. */
  index: number;
  /** Сколько записей в этой пачке. */
  records: number;
  body: T;
};

const DEFAULTS = {
  seed: 1,
  operators: 4,
  evsesPerPool: 1,
  spoilRate: 0,
  unknownPlugRate: 0,
  unknownStatusRate: 0,
  batchSize: 1_000,
};

function plan(input: CataloguePlan) {
  return {
    seed: input.seed ?? DEFAULTS.seed,
    evses: input.evses,
    operators: Math.max(1, input.operators ?? DEFAULTS.operators),
    evsesPerPool: Math.max(1, input.evsesPerPool ?? DEFAULTS.evsesPerPool),
    spoilRate: input.spoilRate ?? DEFAULTS.spoilRate,
    unknownPlugRate: input.unknownPlugRate ?? DEFAULTS.unknownPlugRate,
    unknownStatusRate: input.unknownStatusRate ?? DEFAULTS.unknownStatusRate,
    batchSize: Math.max(1, input.batchSize ?? DEFAULTS.batchSize),
  };
}

type Plan = ReturnType<typeof plan>;

/**
 * Доля, разложенная по номерам: запись i попадает под долю тогда и только
 * тогда, когда счёт долей на ней перевалил через целое. Даёт ровно
 * `floor(N × доля)` отмеченных записей и не зависит от порядка обхода —
 * свойство, без которого пачки считались бы только подряд.
 */
function inShare(index: number, share: number): boolean {
  if (share <= 0) return false;
  if (share >= 1) return true;
  return Math.floor((index + 1) * share) > Math.floor(index * share);
}

/** Повторимое «случайное» число из семени и номера записи, без общего состояния. */
function noise(seed: number, index: number, salt: number): number {
  let value = (seed * 0x9e3779b1 + index * 0x85ebca6b + salt * 0xc2b2ae35) >>> 0;
  value ^= value >>> 15;
  value = Math.imul(value, 0x2545f491) >>> 0;
  value ^= value >>> 13;
  return (value >>> 0) / 0x100000000;
}

function operatorIndexOf(p: Plan, index: number): number {
  return index % p.operators;
}

function operatorIdOf(p: Plan, index: number): string {
  return `SK*P${String(operatorIndexOf(p, index)).padStart(2, "0")}`;
}

/** Номер точки у хаба. Один и тот же во всех выгрузках одного замысла. */
export function evseIdAt(input: CataloguePlan, index: number): string {
  const p = plan(input);
  return `${operatorIdOf(p, index)}*E${String(index).padStart(7, "0")}`;
}

function poolIdOf(p: Plan, index: number): string {
  const within = Math.floor(index / p.operators);
  const pool = Math.floor(within / p.evsesPerPool);
  return `${operatorIdOf(p, index)}*POOL${String(pool).padStart(6, "0")}`;
}

const CITIES = ["Bratislava", "Košice", "Žilina", "Nitra", "Prešov", "Trnava"];
const STREETS = ["Einsteinova", "Hlavná", "Štúrova", "Mlynské nivy", "Vajnorská"];

/** Один из двух видов порчи, которые каталог обязан отбросить. */
type Spoil = "no-coordinates" | "no-operator";

function spoilAt(p: Plan, index: number): Spoil | null {
  if (!inShare(index, p.spoilRate)) return null;
  // Два вида чередуются, чтобы в любой достаточно длинной выгрузке
  // встретились оба: проба меряет и разбор причин пропуска тоже.
  const nth = Math.floor(index * p.spoilRate);
  return nth % 2 === 0 ? "no-coordinates" : "no-operator";
}

function evseDataRecord(p: Plan, index: number): Record<string, unknown> {
  const evseId = `${operatorIdOf(p, index)}*E${String(index).padStart(7, "0")}`;
  const spoil = spoilAt(p, index);
  const unknownPlug = inShare(index, p.unknownPlugRate);
  const lat = 48.1 + noise(p.seed, index, 1) * 0.8;
  const lon = 17.1 + noise(p.seed, index, 2) * 4.0;
  const powerKw = [11, 22, 50, 150, 350][Math.floor(noise(p.seed, index, 3) * 5)];
  const dc = powerKw >= 50;

  const record: Record<string, unknown> = {
    EvseID: evseId,
    ChargingPoolID: poolIdOf(p, index),
    ChargingStationNames: [
      { lang: "sk", value: `Nabíjačka ${index}` },
      { lang: "en", value: `Charger ${index}` },
    ],
    Address: {
      Country: "SVK",
      City: CITIES[index % CITIES.length],
      Street: STREETS[index % STREETS.length],
      HouseNum: String((index % 90) + 1),
      PostalCode: `85${String(index % 1000).padStart(3, "0")}`,
    },
    GeoCoordinates: {
      DecimalDegree: { Latitude: lat.toFixed(6), Longitude: lon.toFixed(6) },
    },
    Plugs: unknownPlug
      ? ["Плазменная розетка"]
      : dc
        ? ["CCS Combo 2 Plug (Cable Attached)"]
        : ["Type 2 Outlet"],
    ChargingFacilities: [
      dc
        ? { PowerType: "DC", Power: powerKw, Voltage: 400, Amperage: 125 }
        : { PowerType: "AC_3_PHASE", Power: powerKw, Voltage: 400, Amperage: 32 },
    ],
    AuthenticationModes: ["NFC RFID Classic", "REMOTE"],
    IsOpen24Hours: true,
    LastUpdate: "2026-12-20T06:00:00Z",
  };

  if (spoil === "no-coordinates") delete record.GeoCoordinates;
  if (spoil !== "no-operator") {
    record.OperatorID = operatorIdOf(p, index);
    record.OperatorName = `Nabíjačky ${operatorIndexOf(p, index)} s.r.o.`;
  }
  return record;
}

/** Группа обёртки, у которой оператор не назван вовсе. */
const NO_OPERATOR = "";

/**
 * Конверт выгрузки станций — `OperatorEvseData` с записями, сгруппированными по
 * оператору. Обёртку с оператором генератор ставит нарочно: в OICP сторона
 * лежит именно в ней, и выгрузка без обёртки проверяла бы другой путь разбора.
 *
 * Отсюда и вид порчи «нет оператора»: убрать поле из самой записи
 * недостаточно — `evseDataRecordsOf` подставит в неё оператора обёртки, и
 * запись разберётся как исправная. Поэтому такие записи складываются в
 * **группу без `OperatorID`**, как и приходит настоящий испорченный ответ.
 */
function evseDataEnvelope(p: Plan, indexes: readonly number[]): unknown {
  const byOperator = new Map<string, Record<string, unknown>[]>();
  for (const index of indexes) {
    const key = spoilAt(p, index) === "no-operator" ? NO_OPERATOR : operatorIdOf(p, index);
    const list = byOperator.get(key) ?? [];
    list.push(evseDataRecord(p, index));
    byOperator.set(key, list);
  }
  return {
    content: {
      EvseData: {
        OperatorEvseData: [...byOperator].map(([operatorId, records]) =>
          operatorId === NO_OPERATOR
            ? { EvseDataRecord: records }
            : {
                OperatorID: operatorId,
                OperatorName: `Nabíjačky ${operatorId.slice(-2)} s.r.o.`,
                EvseDataRecord: records,
              },
        ),
      },
    },
  };
}

function* indexBatches(p: Plan): Generator<{ index: number; indexes: number[] }> {
  let batch = 0;
  for (let from = 0; from < p.evses; from += p.batchSize) {
    const to = Math.min(from + p.batchSize, p.evses);
    const indexes: number[] = [];
    for (let i = from; i < to; i += 1) indexes.push(i);
    yield { index: batch, indexes };
    batch += 1;
  }
}

export function* evseDataBatches(input: CataloguePlan): Generator<Batch<unknown>> {
  const p = plan(input);
  for (const { index, indexes } of indexBatches(p)) {
    yield { index, records: indexes.length, body: evseDataEnvelope(p, indexes) };
  }
}

const STATUSES = ["Available", "Occupied", "Reserved", "OutOfService", "Unknown"];

export function* evseStatusBatches(input: CataloguePlan): Generator<Batch<unknown>> {
  const p = plan(input);
  for (const { index, indexes } of indexBatches(p)) {
    const byOperator = new Map<string, Record<string, unknown>[]>();
    for (const i of indexes) {
      const key = operatorIdOf(p, i);
      const list = byOperator.get(key) ?? [];
      list.push({
        EvseID: evseIdAt(input, i),
        EvseStatus: inShare(i, p.unknownStatusRate)
          ? "Кто его знает"
          : STATUSES[Math.floor(noise(p.seed, i, 4) * STATUSES.length)],
      });
      byOperator.set(key, list);
    }
    yield {
      index,
      records: indexes.length,
      body: {
        content: {
          EvseStatuses: {
            OperatorEvseStatus: [...byOperator].map(([operatorId, records]) => ({
              OperatorID: operatorId,
              EvseStatusRecord: records,
            })),
          },
        },
      },
    };
  }
}

/** Продукты каждого оператора: один по энергии, один по времени с простоем. */
export function pricingProductBody(input: CataloguePlan): unknown {
  const p = plan(input);
  const operators = Math.min(p.operators, Math.max(1, p.evses));
  return {
    content: {
      PricingProductData: Array.from({ length: operators }, (_, operator) => ({
        OperatorID: `SK*P${String(operator).padStart(2, "0")}`,
        OperatorName: `Nabíjačky ${operator} s.r.o.`,
        ProviderID: "SK-PWT",
        PricingDefaultPrice: 0.39,
        PricingDefaultPriceCurrency: "EUR",
        PricingDefaultReferenceUnit: "KILOWATT_HOUR",
        PricingProductDataRecords: [
          {
            ProductID: "AC22",
            ReferenceUnit: "KILOWATT_HOUR",
            ProductPriceCurrency: "EUR",
            PricePerReferenceUnit: 0.32 + operator / 100,
            IsValid24hours: true,
          },
          {
            ProductID: "DC150",
            ReferenceUnit: "KILOWATT_HOUR",
            ProductPriceCurrency: "EUR",
            PricePerReferenceUnit: 0.58 + operator / 100,
            IsValid24hours: true,
            AdditionalReferences: [
              {
                AdditionalReference: "PARKING FEE",
                AdditionalReferenceUnit: "MINUTE",
                PricePerAdditionalReferenceUnit: 0.05,
              },
            ],
          },
        ],
      })),
    },
  };
}

export function* evsePricingBatches(input: CataloguePlan): Generator<Batch<unknown>> {
  const p = plan(input);
  for (const { index, indexes } of indexBatches(p)) {
    yield {
      index,
      records: indexes.length,
      body: {
        content: {
          EvsePricing: indexes.map((i) => ({
            EvseID: evseIdAt(input, i),
            ProviderID: "SK-PWT",
            EvseIDProductList: ["AC22", "DC150"],
          })),
        },
      },
    };
  }
}

export type CdrPlan = {
  seed?: number;
  /** Сколько записей всего, вместе с повторами. */
  count: number;
  /** Доля повторов: та же запись тем же номером сеанса. */
  duplicateRate?: number;
  batchSize?: number;
  /** Между сколькими точками делятся сеансы. */
  evses?: number;
  operators?: number;
};

export type CdrItem = {
  record: OicpChargeDetailRecord;
  /** Эта запись уже приходила раньше. */
  duplicate: boolean;
};

function cdrRecord(p: Plan, seed: number, index: number): OicpChargeDetailRecord {
  const evseIndex = index % Math.max(1, p.evses);
  const energy = 10 + (index % 40) * 0.5;
  const meterStart = 1_000 + index;
  const startedAt = new Date(Date.UTC(2026, 11, 20, 0, 0, 0) + index * 60_000);
  const chargingEnd = new Date(startedAt.getTime() + 45 * 60_000);
  const sessionEnd = new Date(chargingEnd.getTime() + 5 * 60_000);

  return {
    SessionID: `load-probe-cdr-${index}`,
    EvseID: `${operatorIdOf(p, evseIndex)}*E${String(evseIndex).padStart(7, "0")}`,
    PartnerProductID: noise(seed, index, 5) < 0.5 ? "AC22" : "DC150",
    Identification: { RemoteIdentification: { EvcoID: `SK-PWT-C${index}` } },
    SessionStart: startedAt.toISOString(),
    ChargingStart: startedAt.toISOString(),
    ChargingEnd: chargingEnd.toISOString(),
    SessionEnd: sessionEnd.toISOString(),
    MeterValueStart: meterStart,
    MeterValueEnd: Math.round((meterStart + energy) * 1000) / 1000,
    ConsumedEnergy: energy,
  };
}

/**
 * Итоговые записи пачками. Повтор — это **та же запись целиком**: повтор с
 * другими числами проверял бы не идемпотентность приёма, а разрешение
 * расхождений, которого в ТЗ нет.
 */
export function* cdrBatches(input: CdrPlan): Generator<Batch<CdrItem[]>> {
  const p = plan({
    seed: input.seed,
    evses: input.evses ?? Math.max(1, Math.ceil(input.count / 4)),
    operators: input.operators,
    batchSize: input.batchSize,
  });
  const seed = input.seed ?? DEFAULTS.seed;
  const rate = input.duplicateRate ?? 0;

  let batch = 0;
  for (let from = 0; from < input.count; from += p.batchSize) {
    const to = Math.min(from + p.batchSize, input.count);
    const items: CdrItem[] = [];
    for (let i = from; i < to; i += 1) {
      const duplicate = i > 0 && inShare(i, rate);
      items.push({ record: cdrRecord(p, seed, duplicate ? i - 1 : i), duplicate });
    }
    yield { index: batch, records: items.length, body: items };
    batch += 1;
  }
}

export function chargingNotificationBody(args: {
  type: "Start" | "Progress" | "End" | "Error";
  sessionId: string;
  evseId: string;
  energyKwh?: number;
  durationSec?: number;
  productId?: string;
}): Record<string, unknown> {
  const body: Record<string, unknown> = {
    Type: args.type,
    SessionID: args.sessionId,
    EvseID: args.evseId,
  };
  if (args.productId) body.PartnerProductID = args.productId;
  if (args.durationSec !== undefined) body.ChargingDuration = args.durationSec * 1000;
  if (args.energyKwh !== undefined) {
    if (args.type === "Progress") body.ConsumedEnergyProgress = args.energyKwh;
    else body.ConsumedEnergy = args.energyKwh;
  }
  if (args.type === "Error") {
    body.ErrorType = "connector_lock_failure";
    body.ErrorAdditionalInfo = "станция сообщила об ошибке замка";
  }
  return body;
}

/**
 * Ответ хаба на команду. Коды здесь — полный набор протокола, а не пять кодов
 * нашего входящего адреса: отвечает хаб, а не мы.
 */
export function acknowledgementBody(args: {
  accepted: boolean;
  code?: string;
  description?: string;
  sessionId?: string;
}): Record<string, unknown> {
  const body: Record<string, unknown> = {
    Result: args.accepted,
    StatusCode: {
      Code: args.code ?? (args.accepted ? "000" : "021"),
      Description: args.description ?? (args.accepted ? "Success" : "Hub error"),
    },
  };
  if (args.sessionId) body.SessionID = args.sessionId;
  return body;
}
