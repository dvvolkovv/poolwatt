// Чек §46 для зарядки, оплаченной удержанием PLWT — раздел 5.5 поручения.
//
// Это не строка `Receipt`. Та модель держит деньги, НДС, реквизиты сети и
// сожжённые партии реестра, а здесь денег нет ни одной: есть кВт·ч и единицы
// PLWT, есть блок и номер транзакции, которой сеть закрыла удержание. Чек
// собирается из самой сессии — она и есть документ.
//
// Открывает его водитель, у которого может не быть учётной записи Poolwatt
// вовсе: единственное, чем он владеет, — код из QR. Поэтому чек читается по
// коду, и код этот не угадывается (16 случайных знаков).

import type { PlwtSessionView } from "./hold-service";
import { readSessionByCode } from "./hold-service";
import { UNITS_PER_KWH } from "./session-ref";

export interface PlwtReceipt {
  code: string;
  sessionRef: string;
  pointName: string;
  pointAddress: string;
  connectorType: string;
  connectorPowerKw: number;
  startedAt: string | null;
  endedAt: string | null;
  deliveredKwh: string;
  /** Списано в PLWT — то же число, что кВт·ч, но пришедшее из сети. */
  capturedPlwt: string;
  refundedPlwt: string;
  closeBlock: string | null;
  closeTx: string | null;
  closeReason: string | null;
  /** Адрес водителя сокращённо: целиком он в чеке не нужен. */
  payerShort: string | null;
  simulated: boolean;
}

/** Единицы сети в PLWT: 1000 единиц = 1 PLWT = 1 кВт·ч, три знака. */
export function unitsToPlwt(units: string | bigint): string {
  const value = BigInt(units);
  const whole = value / BigInt(UNITS_PER_KWH);
  const rest = value % BigInt(UNITS_PER_KWH);
  return `${whole}.${rest.toString().padStart(3, "0")}`;
}

/** `tr5Pay…river` — начало и хвост, чтобы водитель узнал свой адрес. */
export function shortAddress(address: string | null): string | null {
  if (!address) return null;
  return address.length <= 14 ? address : `${address.slice(0, 6)}…${address.slice(-5)}`;
}

/** Чек есть только у рассчитанного сеанса: до расчёта итог ещё не итог. */
export function buildPlwtReceipt(session: PlwtSessionView): PlwtReceipt | null {
  if (session.status !== "SETTLED") return null;
  return {
    code: session.code,
    sessionRef: session.sessionRef,
    pointName: session.pointName,
    pointAddress: session.pointAddress,
    connectorType: session.connectorType,
    connectorPowerKw: session.connectorPowerKw,
    startedAt: session.startedAt,
    endedAt: session.endedAt,
    deliveredKwh: session.deliveredKwh,
    capturedPlwt: unitsToPlwt(session.capturedUnits),
    refundedPlwt: unitsToPlwt(session.refundedUnits),
    closeBlock: session.closeBlock,
    closeTx: session.closeTx,
    closeReason: session.closeReason,
    payerShort: shortAddress(session.payer),
    simulated: session.simulated,
  };
}

export async function readPlwtReceiptByCode(code: string): Promise<PlwtReceipt | null> {
  if (!code) return null;
  const session = await readSessionByCode(code);
  return session ? buildPlwtReceipt(session) : null;
}
