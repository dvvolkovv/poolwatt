// Машина состояний роумингового сеанса — этап 1 единого ТЗ, пункт 6 перечня
// сдачи («машина состояний сессии в код-ориентированном виде: переходы,
// таймауты, кто инициирует»).
//
// Деньги машина не двигает. Каждый переход называет **требуемое действие с
// деньгами**, а исполняет его платёжный контур (`payment-port.ts`). Так
// переход проверяется тестом без эквайринга — а эквайринга у нас нет, гейт
// `cryptoAcquiringOpen` закрыт.
//
// Главное правило ТЗ, которое здесь выражено: «деньги списываются только
// после CDR». Ни один переход до `COMPLETED` не требует `capture`.

export type RoamingSessionState =
  | "STARTING"
  | "CHARGING"
  | "STOPPING"
  | "COMPLETED"
  | "SETTLED"
  | "PAYMENT_DUE"
  | "FAILED";

export type RoamingSessionEvent =
  /** Станция через хаб приняла команду старта. */
  | "startAccepted"
  /** Станция отклонила старт. */
  | "startRejected"
  /** 60 секунд без ответа станции. */
  | "timeout"
  /** Водитель нажал «Остановить». */
  | "stopRequested"
  /** Стоимость дошла до 100 % холда — останавливаем сами. */
  | "holdExhausted"
  /** Кабель отключён на станции. */
  | "cableUnplugged"
  /** Станция сообщила, что сеанс закончен. */
  | "sessionEnded"
  /** Пришёл CDR, итог укладывается в холд. */
  | "cdrWithinHold"
  /** Пришёл CDR, итог больше холда. */
  | "cdrOverHold"
  /** Доплата прошла. */
  | "extraCharged";

/** Что должен сделать платёжный контур после перехода. */
export type MoneyAction = "none" | "release" | "capture" | "chargeExtra";

export type TransitionResult = {
  state: RoamingSessionState;
  money: MoneyAction;
};

export class InvalidTransitionError extends Error {}

/** ТЗ: «станция не ответила на команду за 60 секунд — отмена, разблокировка холда». */
export const START_TIMEOUT_MS = 60_000;
/** ТЗ, пуши: «Оператор ещё не прислал итог» — нет CDR 24 часа. */
export const CDR_DELAY_NOTICE_MS = 24 * 3_600_000;
/** ТЗ: «CDR не пришёл 48 часов — запрос в хаб, сумма в холде». */
export const CDR_ESCALATION_MS = 48 * 3_600_000;

type TransitionTable = {
  [S in RoamingSessionState]: Partial<
    Record<RoamingSessionEvent, TransitionResult>
  >;
};

const TRANSITIONS: TransitionTable = {
  STARTING: {
    startAccepted: { state: "CHARGING", money: "none" },
    startRejected: { state: "FAILED", money: "release" },
    timeout: { state: "FAILED", money: "release" },
  },
  CHARGING: {
    stopRequested: { state: "STOPPING", money: "none" },
    holdExhausted: { state: "STOPPING", money: "none" },
    cableUnplugged: { state: "COMPLETED", money: "none" },
  },
  STOPPING: {
    sessionEnded: { state: "COMPLETED", money: "none" },
    // Водитель нажал стоп, а в это время кабель вынули на станции.
    cableUnplugged: { state: "COMPLETED", money: "none" },
  },
  COMPLETED: {
    cdrWithinHold: { state: "SETTLED", money: "capture" },
    cdrOverHold: { state: "PAYMENT_DUE", money: "none" },
  },
  PAYMENT_DUE: {
    extraCharged: { state: "SETTLED", money: "chargeExtra" },
  },
  SETTLED: {},
  FAILED: {},
};

/**
 * События, повтор которых в уже достигнутом состоянии — не ошибка, а второе
 * сообщение от той же стороны. Идемпотентность по `cdr_id` требуется ТЗ
 * прямо: хаб вправе прислать CDR дважды, и второй раз он ничего не двигает.
 */
const ALREADY_DONE: Partial<Record<RoamingSessionState, readonly RoamingSessionEvent[]>> = {
  SETTLED: ["cdrWithinHold", "cdrOverHold", "extraCharged", "sessionEnded", "cableUnplugged"],
  FAILED: ["startRejected", "timeout"],
  STOPPING: ["stopRequested", "holdExhausted"],
  COMPLETED: ["sessionEnded", "cableUnplugged"],
  // Расчёт уже идёт, а станция всё ещё повторяет своё «кабель вынут».
  PAYMENT_DUE: ["cableUnplugged", "sessionEnded"],
  CHARGING: ["startAccepted"],
};

export function applyEvent(
  state: RoamingSessionState,
  event: RoamingSessionEvent,
): TransitionResult {
  const next = TRANSITIONS[state][event];
  if (next) return next;

  if (ALREADY_DONE[state]?.includes(event)) {
    return { state, money: "none" };
  }

  throw new InvalidTransitionError(
    `Сеанс в состоянии ${state} не принимает событие ${event}`,
  );
}

/** Что делать по истечении срока. Решает вызывающий; машина только отвечает. */
/**
 * `sendStop` стоит в этом перечне особняком: он не по часам, а по состоянию —
 * сеанс в STOPPING, которому команда остановки ещё не уходила. Поэтому
 * `dueActions` его не возвращает никогда, а решает о нём `pendingActions`.
 */
export type DueAction = "cancelAndRelease" | "notifyDelay" | "askHub" | "sendStop";

export type SessionClock = {
  state: RoamingSessionState;
  /** Когда сеанс вошёл в это состояние. */
  since: Date;
};

export function dueActions(clock: SessionClock, now: Date): DueAction[] {
  const age = now.getTime() - clock.since.getTime();
  if (clock.state === "STARTING") {
    return age > START_TIMEOUT_MS ? ["cancelAndRelease"] : [];
  }
  if (clock.state === "COMPLETED") {
    const actions: DueAction[] = [];
    if (age > CDR_DELAY_NOTICE_MS) actions.push("notifyDelay");
    // Сумма при этом остаётся в холде, а статус у водителя — «ожидаем итог от
    // оператора»: отпустить холд раньше CDR значит отдать чужую энергию даром.
    if (age > CDR_ESCALATION_MS) actions.push("askHub");
    return actions;
  }
  return [];
}
