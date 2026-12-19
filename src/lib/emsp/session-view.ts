/**
 * Что показывает экран хода зарядки — экран 6 ТЗ («Таймер, кВт·ч, мощность,
 * стоимость, % блокировки»).
 *
 * Чистая функция, потому что у каждой величины здесь есть ловушка, и каждую
 * проверяет случай в тесте:
 *
 *   * **время считается до последнего слова хаба**, а не до «сейчас». Пока
 *     канал молчит, таймер, бегущий по часам телефона, рисовал бы зарядку,
 *     которой, может быть, уже нет;
 *   * **доли удержания нет, пока нет стоимости.** Ноль процентов — это
 *     утверждение «потрачено нисколько», а мы просто не знаем;
 *   * **доля не вылезает за сто**: по ТЗ на ста процентах уходит StopSession,
 *     и полоса в 150 % означала бы, что правило не сработало, — но врать о
 *     сумме ради полосы нельзя, поэтому за потолок обрезается только полоса,
 *     а стоимость остаётся как есть.
 */

import { freshnessOf, type Freshness } from "./freshness";
import type { RoamingSessionState } from "./session-state";

/** Доля удержания, после которой ТЗ требует пуш водителю. */
export const HOLD_WARN_RATIO = 0.8;

const LIVE_STATES: readonly RoamingSessionState[] = ["STARTING", "CHARGING", "STOPPING"];

export type SessionViewInput = {
  status: RoamingSessionState;
  currency: string;
  holdAmount: number;
  energyKwh: number;
  runningCost: number | null;
  startedAt: Date | null;
  lastSeenAt: Date | null;
  endedAt: Date | null;
};

export type SessionView = {
  status: RoamingSessionState;
  /** Сеанс ещё идёт: экран обновляется и показывает «Остановить». */
  live: boolean;
  /** Сеанс кончился, итога от оператора ещё нет. */
  awaitingCdr: boolean;
  currency: string;
  energyKwh: number;
  runningCost: number | null;
  holdAmount: number;
  holdUsedPercent: number | null;
  holdWarning: boolean;
  durationSec: number | null;
  freshness: Freshness;
};

export function buildSessionView(input: SessionViewInput, now: Date): SessionView {
  const until = input.endedAt ?? input.lastSeenAt ?? now;
  const durationSec = input.startedAt
    ? Math.max(0, Math.round((until.getTime() - input.startedAt.getTime()) / 1000))
    : null;

  const ratio =
    input.runningCost !== null && input.holdAmount > 0
      ? input.runningCost / input.holdAmount
      : null;

  return {
    status: input.status,
    live: LIVE_STATES.includes(input.status),
    awaitingCdr: input.status === "COMPLETED",
    currency: input.currency,
    energyKwh: input.energyKwh,
    runningCost: input.runningCost,
    holdAmount: input.holdAmount,
    holdUsedPercent: ratio === null ? null : Math.min(100, Math.floor(ratio * 100)),
    holdWarning: ratio !== null && ratio >= HOLD_WARN_RATIO,
    durationSec,
    freshness: freshnessOf(input.lastSeenAt, now),
  };
}
