// Расчёт до старта — этап 1 единого ТЗ, раздел «Тарифы, расчёт цены,
// предавторизация».
//
// Цена = тариф CPO + наценка Poolwatt. Курсовая надбавка и крипто-сумма сюда
// не входят: их даёт эквайринг Trientes вместе с курсом на момент холда, а
// эквайринга нет (гейт `cryptoAcquiringOpen` закрыт). Выдуманный курс на чеке
// — то же самое, что выдуманная цена.

import { ceilMoney, roundMoney } from "@/lib/exchange/precision";
import { markupFor, type MarkupRate } from "./driver-cost";
import { priceTariff, type ChargingPeriod, type CpoTariff, type PriceBreakdown } from "./tariff";

/** ТЗ: «ориентировочная цена … по умолчанию 30 кВт·ч». */
export const DEFAULT_TARGET_KWH = 30;

/** ТЗ: «предавторизация: ориентир × коэффициент (по умолчанию 1,3)». */
export const PREAUTH_FACTOR = 1.3;

/** ТЗ: срок жизни расчёта — 120 с, дальше `QUOTE_EXPIRED`. */
export const QUOTE_TTL_MS = 120_000;

/**
 * Наценка Poolwatt. Настраивается по стране, CPO и типу станции — но
 * значения по умолчанию у неё нет ни одного: ноль тоже цена, и поставить её
 * за владельца значит продавать чужую энергию по решению программы. Сама
 * форма ставки и счёт наценки живут в `driver-cost.ts` — там же, где считают
 * деньги водителя по факту, иначе расчёт до старта и расчёт по факту
 * расходятся.
 */
export type Markup = MarkupRate;

/**
 * Кто отвечает на вопрос «какая у нас наценка здесь». Источник — таблица
 * `MarkupRule` (решение владельца 2026-12-19), поэтому ответ асинхронный:
 * ставка живёт в базе и правится экономистами, а не в коде.
 */
export type MarkupResolver = (context: {
  country?: string | null;
  zoneCode?: string | null;
  operatorId?: string | null;
  stationKind?: string | null;
  cpoPricePerKwh?: number | null;
}) => Promise<Markup | null> | Markup | null;

/** Минимум и максимум холда по стране и типу станции — настройка оператора. */
export type HoldLimits = {
  minAmount?: number;
  maxAmount?: number;
};

/** Наценка в этом месте не настроена — расчёт не выдаётся вовсе. */
export class MarkupNotSetError extends Error {}

/** Расчёт протух (120 с) — приложение пересчитывает сам. */
export class QuoteExpiredError extends Error {}

export type QuoteInput = {
  tariff: CpoTariff;
  /** Сколько кВт·ч хочет водитель; нет — 30 по умолчанию. */
  targetKwh?: number;
  /** Мощность выбранного разъёма: из неё берётся ожидаемая длительность. */
  powerKw?: number;
  now: Date;
  /** `null` — наценка не настроена, и это отказ. */
  markup: Markup | null;
  holdLimits?: HoldLimits;
};

export type Quote = {
  currency: string;
  estimateKwh: number;
  estimateDurationSec: number;
  /** Известна ли мощность разъёма. Нет — время в ориентир не вошло вовсе. */
  durationKnown: boolean;
  breakdown: PriceBreakdown;
  cpoTotal: number;
  /**
   * Ставка наценки, которую водитель принял, нажимая «начать». Снимок кладётся
   * в строку сеанса, и дальше ставку берут отсюда ход зарядки, итоговая запись
   * и чек: без неё пересчитать наценку по настоящему объёму нечем.
   */
  markup: MarkupRate;
  markupTotal: number;
  total: number;
  holdAmount: number;
  /** Потолок страны ниже самого итога — холд поднят до итога, а не обрезан. */
  holdCappedByLimit: boolean;
  /** Итог в EUR; `null`, если тариф в другой валюте и курса нет. */
  eurTotal: number | null;
  eurUnavailableReason: "FX_RATE_UNKNOWN" | null;
  createdAt: Date;
  expiresAt: Date;
};

export function buildQuote(input: QuoteInput): Quote {
  if (input.markup === null) {
    throw new MarkupNotSetError(
      "Наценка Poolwatt для этой станции не настроена: цену назначает владелец, а не программа",
    );
  }

  const estimateKwh = input.targetKwh ?? DEFAULT_TARGET_KWH;
  const durationKnown = Boolean(input.powerKw && input.powerKw > 0);
  // Мощность неизвестна — время в ориентир не идёт вовсе. Подставить ноль
  // молча значило бы показать водителю цену без повремённой части.
  const estimateDurationSec = durationKnown
    ? Math.round((estimateKwh / (input.powerKw as number)) * 3600)
    : 0;

  const period: ChargingPeriod = {
    startedAt: input.now,
    energyKwh: estimateKwh,
    durationSec: estimateDurationSec,
    powerKw: input.powerKw,
  };

  const breakdown = priceTariff(input.tariff, [period]);
  const markupTotal = markupFor(input.markup, estimateKwh, breakdown.cpoTotal);
  const total = roundMoney(breakdown.cpoTotal + markupTotal);

  // Округление вверх: удержание не имеет права недобрать.
  let holdAmount = ceilMoney(total * PREAUTH_FACTOR);
  let holdCappedByLimit = false;
  const limits = input.holdLimits;
  if (limits?.minAmount !== undefined && holdAmount < limits.minAmount) {
    holdAmount = roundMoney(limits.minAmount);
  }
  if (limits?.maxAmount !== undefined && holdAmount > limits.maxAmount) {
    holdAmount = roundMoney(limits.maxAmount);
    holdCappedByLimit = true;
  }
  if (holdAmount < total) {
    // Потолок страны ниже самого ориентира: держать меньше, чем сеанс почти
    // наверняка будет стоить, — значит заранее завести долг водителя.
    holdAmount = total;
    holdCappedByLimit = true;
  }

  const isEur = input.tariff.currency === "EUR";

  return {
    currency: input.tariff.currency,
    estimateKwh,
    estimateDurationSec,
    durationKnown,
    breakdown,
    cpoTotal: breakdown.cpoTotal,
    markup: input.markup,
    markupTotal,
    total,
    holdAmount,
    holdCappedByLimit,
    eurTotal: isEur ? total : null,
    eurUnavailableReason: isEur ? null : "FX_RATE_UNKNOWN",
    createdAt: input.now,
    expiresAt: new Date(input.now.getTime() + QUOTE_TTL_MS),
  };
}

export function isQuoteExpired(quote: Quote, now: Date): boolean {
  return now.getTime() > quote.expiresAt.getTime();
}

export function assertQuoteFresh(quote: Quote, now: Date): void {
  if (isQuoteExpired(quote, now)) {
    throw new QuoteExpiredError("Расчёт старше 120 секунд: цену надо пересчитать");
  }
}
