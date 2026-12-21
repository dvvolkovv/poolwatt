/**
 * Чек роуминговой зарядки — экран 7 ТЗ («кВт·ч, время, разбивка цены, курс,
 * списано, возвращено, логотип CPO, поставщик энергии — CPO»).
 *
 * Чек — налоговый документ, и всё, чего в нём нет на самом деле, остаётся
 * пустым, а не нулевым. Отсюда четыре правила этого файла:
 *
 *   * **разбивка обязательна.** В OICP оператор не присылает ни суммы, ни
 *     периодов цены — считает наш движок, и его строки единственное, по чему
 *     потом разбирают спор. CDR без разбивки чеком не становится: показать
 *     итог без оснований значит предложить водителю поверить на слово;
 *   * **наценка Poolwatt — отдельная строка, и считается она ставкой по
 *     настоящему объёму.** Растворить её в цене CPO значило бы выдать свою
 *     выручку за цену энергии, а взять наценку с ориентира — взять деньги за
 *     кВт·ч, которых не было. Нет ставки в снимке — наценка объявляется
 *     неизвестной, а итогом остаётся цена CPO;
 *   * **НДС — только тот, что передал оператор**, и страна НДС — страна
 *     станции. Своей ставки мы на чужую энергию не ставим;
 *   * **списано и возвращено пусты, пока нет эквайринга.** Это единственные
 *     строки чека, которые приходят не от хаба, а от платёжного контура, и
 *     контура ещё нет.
 */

import { roundMoney } from "@/lib/exchange/precision";
import { driverCost, type MarkupRate } from "./driver-cost";
import type { PriceBreakdown } from "./tariff";

/** CDR без разбивки движка — чек не собирается. */
export class ReceiptBreakdownMissingError extends Error {}

export type ReceiptCdr = {
  cdrId: string;
  currency: string;
  totalEnergyKwh: number;
  totalTimeSec: number;
  totalParkingSec: number;
  cpoTotal: number;
  vatAmount: number | null;
  breakdown: unknown;
  startedAt: Date;
  endedAt: Date;
};

/** Снимок расчёта, который водитель видел, когда соглашался. */
export type ReceiptQuoteSnapshot = {
  /**
   * Ставка наценки из снимка. `null`/нет — ставка неизвестна, и наценку мы не
   * выдумываем. Наценки с ориентира (`markupTotal` снимка) чеку мало: объём
   * оказался другим, а ставка за кВт·ч считается по настоящему.
   */
  markup?: MarkupRate | null;
  total?: number | null;
  eurTotal?: number | null;
};

export type ReceiptSession = {
  currency: string;
  holdAmount: number;
  quote: ReceiptQuoteSnapshot;
};

export type ReceiptOperator = {
  name: string;
  countryCode: string;
};

export type ReceiptView = {
  cdrId: string;
  currency: string;
  energyKwh: number;
  durationSec: number;
  parkingSec: number;
  startedAt: Date;
  endedAt: Date;
  timeZone: string;
  lines: PriceBreakdown["lines"];
  cpoTotal: number;
  /** `null` — снимка расчёта нет, и наценку мы не выдумываем. */
  markupTotal: number | null;
  markupUnknown: boolean;
  total: number;
  vatAmount: number | null;
  vatCountry: string;
  eurTotal: number | null;
  eurUnavailableReason: "FX_RATE_UNKNOWN" | null;
  holdAmount: number;
  /** Насколько итог превысил удержание: долг водителя, если он есть. */
  overHold: number;
  /** Сколько списано и возвращено — из платёжного контура, которого ещё нет. */
  captured: number | null;
  released: number | null;
  energySupplier: string;
  /** Poolwatt — посредник, а не поставщик энергии. Пишется словами. */
  intermediary: true;
};

function asBreakdown(value: unknown): PriceBreakdown {
  if (!value || typeof value !== "object") {
    throw new ReceiptBreakdownMissingError(
      "У итоговой записи нет разбивки расчёта: по такому чеку спор не разобрать",
    );
  }
  const candidate = value as Partial<PriceBreakdown>;
  if (!Array.isArray(candidate.lines)) {
    throw new ReceiptBreakdownMissingError(
      "В разбивке расчёта нет ни одной строки: по такому чеку спор не разобрать",
    );
  }
  return candidate as PriceBreakdown;
}

export function buildReceiptView(input: {
  cdr: ReceiptCdr;
  session: ReceiptSession;
  operator: ReceiptOperator;
  timeZone: string;
}): ReceiptView {
  const { cdr, session, operator } = input;
  const breakdown = asBreakdown(cdr.breakdown);

  // Тем же счётчиком, что и расчёт до старта, — иначе цена, которую водитель
  // принял, и цена в чеке снова разойдутся.
  const money = driverCost({
    cpoTotal: cdr.cpoTotal,
    energyKwh: cdr.totalEnergyKwh,
    markup: session.quote.markup ?? null,
  });
  const markupTotal = money === null ? null : money.markupTotal;
  const total = money === null ? roundMoney(cdr.cpoTotal) : money.total;

  const isEur = cdr.currency === "EUR";

  return {
    cdrId: cdr.cdrId,
    currency: cdr.currency,
    energyKwh: cdr.totalEnergyKwh,
    durationSec: cdr.totalTimeSec,
    parkingSec: cdr.totalParkingSec,
    startedAt: cdr.startedAt,
    endedAt: cdr.endedAt,
    timeZone: input.timeZone,
    lines: breakdown.lines,
    cpoTotal: cdr.cpoTotal,
    markupTotal,
    markupUnknown: markupTotal === null,
    total,
    vatAmount: cdr.vatAmount,
    vatCountry: operator.countryCode,
    eurTotal: isEur ? total : null,
    eurUnavailableReason: isEur ? null : "FX_RATE_UNKNOWN",
    holdAmount: session.holdAmount,
    overHold: Math.max(0, roundMoney(total - session.holdAmount)),
    captured: null,
    released: null,
    energySupplier: operator.name,
    intermediary: true,
  };
}
