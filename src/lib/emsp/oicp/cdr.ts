// `ChargeDetailRecord` OICP → итоговая запись сеанса.
//
// Разница с OCPI здесь самая крупная во всём адаптере: **в OICP итог не несёт
// денег**. Ни суммы, ни валюты, ни периодов тарификации — только объём,
// показания счётчика и время. Сумму к списанию считает наш тарифный движок по
// тому продукту, который CPO объявил для этой точки, а `PartnerProductID` в
// самом CDR называет продукт сеанса.
//
// Отсюда два правила:
//
//   * нет тарифа или по тарифу считать нечем — `CdrPriceUnknownError`, и сеанс
//     идёт к людям, а не к списанию по выдуманной сумме;
//   * в сохранённой записи видно, что цену считали мы (`pricedBy: "poolwatt"`).
//     Иначе через год не отличить сумму оператора от своей, а в OICP оператор
//     сумм не присылает вовсе.

import type { CdrInput } from "../session-store";
import { type ChargingPeriod, type CpoTariff, TariffUnknownError, priceTariff } from "../tariff";
import type { OicpChargeDetailRecord } from "./types";

/** Итог, из которого нельзя достать измеренную часть. */
export class CdrUnusableError extends Error {}

/** Измерения есть, а цены по ним не выходит. Разбирают люди. */
export class CdrPriceUnknownError extends Error {}

/** Расхождение объёма со счётчиком, с которого спорят. */
const METER_TOLERANCE_KWH = 0.01;

export type MeasuredCdr = {
  hubId: string;
  /** В OICP отдельного `cdr_id` нет: итог приходит по `SessionID`. */
  cdrId: string;
  sessionId: string;
  evseId: string;
  /** `PartnerProductID` — по нему выбирается тариф. */
  productId: string | null;
  startedAt: Date;
  endedAt: Date;
  totalEnergyKwh: number;
  totalTimeSec: number;
  totalParkingSec: number;
  meterStartKwh: number | null;
  meterEndKwh: number | null;
  /** Объём и разность показаний расходятся больше чем на 0,01 кВт·ч. */
  meterMismatch: boolean;
  /** Ровно один период: более дробного разбиения в OICP нет. */
  periods: ChargingPeriod[];
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function moment(value: unknown, what: string): Date | null {
  const raw = text(value);
  if (!raw) return null;
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) {
    throw new CdrUnusableError(`${what}: время не разбирается (${raw})`);
  }
  return date;
}

function kwh(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Объём хранится с точностью до Вт·ч; разность показаний округляем к ней же. */
function roundKwh(value: number): number {
  return Math.round((value + Number.EPSILON) * 1000) / 1000;
}

function seconds(from: Date, to: Date): number {
  return Math.max(0, Math.round((to.getTime() - from.getTime()) / 1000));
}

/**
 * Измеренная часть итога. Денег здесь нет и быть не может.
 */
export function toMeasuredCdr(
  record: OicpChargeDetailRecord,
  options: { hubId: string },
): MeasuredCdr {
  const sessionId = text(record.SessionID);
  if (!sessionId) throw new CdrUnusableError("нет SessionID: итог не к чему отнести");

  const evseId = text(record.EvseID);
  if (!evseId) throw new CdrUnusableError("нет EvseID: неизвестно, где заряжались");

  const sessionStart = moment(record.SessionStart, "начало сеанса");
  const sessionEnd = moment(record.SessionEnd, "конец сеанса");
  const chargingStart = moment(record.ChargingStart, "начало зарядки");
  const chargingEnd = moment(record.ChargingEnd, "конец зарядки");

  if (sessionStart && sessionEnd && sessionEnd.getTime() < sessionStart.getTime()) {
    throw new CdrUnusableError("конец сеанса раньше его начала");
  }

  const start = chargingStart ?? sessionStart;
  const end = chargingEnd ?? sessionEnd;
  if (!start || !end) throw new CdrUnusableError("нет времени сеанса");
  if (end.getTime() < start.getTime()) {
    throw new CdrUnusableError("конец сеанса раньше начала");
  }

  const chargingSec = seconds(start, end);
  const sessionSec =
    sessionStart && sessionEnd && sessionEnd.getTime() >= sessionStart.getTime()
      ? seconds(sessionStart, sessionEnd)
      : chargingSec;
  // Простой — это сеанс минус зарядка. «Зарядка дольше сеанса» бывает от часов
  // станции, а не от физики, и отрицательным простой не делаем.
  const parkingSec = chargingStart && chargingEnd ? Math.max(0, sessionSec - chargingSec) : 0;

  const meterStart = kwh(record.MeterValueStart);
  const meterEnd = kwh(record.MeterValueEnd);
  const byMeter =
    meterStart !== null && meterEnd !== null ? roundKwh(meterEnd - meterStart) : null;
  const consumed = kwh(record.ConsumedEnergy);

  // Расчётная величина OICP — `ConsumedEnergy`; счётчик остаётся
  // доказательством и признаком расхождения.
  const totalEnergyKwh = consumed ?? byMeter;
  if (totalEnergyKwh === null) {
    throw new CdrUnusableError("объёма нет ни в ConsumedEnergy, ни в показаниях счётчика");
  }
  if (totalEnergyKwh < 0) throw new CdrUnusableError(`объём отрицательный: ${totalEnergyKwh}`);

  const meterMismatch =
    consumed !== null && byMeter !== null
      ? Math.abs(consumed - byMeter) > METER_TOLERANCE_KWH
      : false;

  return {
    hubId: options.hubId,
    cdrId: sessionId,
    sessionId,
    evseId,
    productId: text(record.PartnerProductID) || null,
    startedAt: start,
    endedAt: end,
    totalEnergyKwh,
    totalTimeSec: chargingSec,
    totalParkingSec: parkingSec,
    meterStartKwh: meterStart,
    meterEndKwh: meterEnd,
    meterMismatch,
    periods: [
      {
        startedAt: start,
        energyKwh: totalEnergyKwh,
        durationSec: chargingSec,
        parkingSec,
        // Мощности в CDR OICP нет ни в одном поле, и подставлять её нечем.
      },
    ],
  };
}

/**
 * Итог к приёму в базу: измерения плюс цена нашего движка. Тариф — тот, что
 * действует у точки на продукт `PartnerProductID`; его читает вызывающий
 * (`readTariffForConnector`), потому что здесь базы нет.
 */
export function toCdrInput(measured: MeasuredCdr, tariff: CpoTariff | null): CdrInput {
  if (!tariff) {
    throw new CdrPriceUnknownError(
      `Итог ${measured.cdrId}: тарифа у точки ${measured.evseId} нет — считать не по чему`,
    );
  }

  let breakdown;
  try {
    breakdown = priceTariff(tariff, measured.periods);
  } catch (error) {
    if (error instanceof TariffUnknownError) {
      throw new CdrPriceUnknownError(`Итог ${measured.cdrId}: ${error.message}`);
    }
    throw error;
  }

  return {
    hubId: measured.hubId,
    cdrId: measured.cdrId,
    sessionId: measured.sessionId,
    evseId: measured.evseId,
    currency: breakdown.currency,
    totalEnergyKwh: measured.totalEnergyKwh,
    totalTimeSec: measured.totalTimeSec,
    totalParkingSec: measured.totalParkingSec,
    cpoTotal: breakdown.cpoTotal,
    vatAmount: breakdown.vatAmount,
    startedAt: measured.startedAt,
    endedAt: measured.endedAt,
    periods: {
      protocol: "OICP 2.3",
      // В OICP оператор сумм не присылает: цену посчитали мы, и это должно
      // быть видно в самой записи, а не только в коде.
      pricedBy: "poolwatt",
      productId: measured.productId,
      meterStartKwh: measured.meterStartKwh,
      meterEndKwh: measured.meterEndKwh,
      meterMismatch: measured.meterMismatch,
      periods: measured.periods.map((period) => ({
        startedAt: period.startedAt.toISOString(),
        energyKwh: period.energyKwh,
        durationSec: period.durationSec,
        parkingSec: period.parkingSec ?? 0,
      })),
    },
    breakdown: {
      tariffId: tariff.id,
      currency: breakdown.currency,
      cpoTotal: breakdown.cpoTotal,
      vatAmount: breakdown.vatAmount,
      lines: breakdown.lines,
    },
  };
}
