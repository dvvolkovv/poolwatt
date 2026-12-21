// Приём трёх сообщений хаба — задача 1.1.8 этапа 1.
//
// Разбор у всех трёх был написан раньше (`notifications.ts`, `cdr.ts`), память
// сеанса и журнал — тоже; здесь живёт то, чего не было: **решение, что делать с
// разобранным сообщением**, и ответ, которым хаб довольствуется.
//
// Главное правило ответа лежит в `acknowledgement.ts`: отказ — это 200 с
// `Result: false`, а не 4xx. Здесь к нему добавляется второе: **наружу идёт
// короткая английская строка, а в журнал — наши слова.** Хаб читает
// `Description` глазами чужой поддержки; разбираем случай мы, и разбираем по
// журналу.

import { randomUUID } from "node:crypto";

import { sendEmail } from "@/lib/email";
import { writeAudit } from "@/lib/exchange/audit";
import { pushChannel, sendPushToUser } from "@/lib/push/send";

import { readTariffForEvse, TariffAmbiguousError, UnknownEvseError } from "../catalogue";
import { driverCost, markupRateOf } from "../driver-cost";
import { PRIMARY_HUB_ID } from "../hubs";
import { acquiring } from "../payment-port";
import {
  type RoamingSessionEvent,
  type RoamingSessionState,
  InvalidTransitionError,
  applyEvent,
} from "../session-state";
import { HOLD_WARN_RATIO } from "../session-view";
import { UnknownSessionError, ingestCdr, updateSession } from "../session-store";
import { type ChargingPeriod, TariffUnknownError, priceTariff } from "../tariff";
import { prisma } from "@/lib/prisma";

import { type HubStatusCode, authorizationStart, hubAcknowledgement } from "./acknowledgement";
import { CdrPriceUnknownError, CdrUnusableError, toCdrInput, toMeasuredCdr } from "./cdr";
import { NotificationUnusableError, readChargingNotification } from "./notifications";
import { providerIdOf } from "./endpoints";
import { normalizeRfidUid } from "./tokens";
import type { OicpChargeDetailRecord } from "./types";

type Env = Record<string, string | undefined>;
type Db = typeof prisma;

export type InboundJournal = {
  module: "Sessions" | "CDRs" | "Authorization";
  action: string;
  correlationId: string | null;
  ok: boolean;
  /** Наши слова о случае — то, по чему его будут разбирать. */
  error: string | null;
};

export type InboundResult = {
  body: Record<string, unknown>;
  journal: InboundJournal;
};

/** Состояния, после которых сеанс закончен и числа его трогать нельзя. */
const ENDED: readonly RoamingSessionState[] = [
  "COMPLETED",
  "SETTLED",
  "PAYMENT_DUE",
  "FAILED",
];

export type NotificationPlan =
  /** Применить к сеансу; `event: null` — состояние не меняется. */
  | { kind: "apply"; event: RoamingSessionEvent | null }
  /** Принять вежливо и ничего не двигать. */
  | { kind: "late" }
  /** Машина состояний такого не принимает: разбирают люди. */
  | { kind: "conflict" };

/**
 * Что делать с уведомлением, зная только его вид и состояние сеанса.
 *
 * Два случая, из-за которых эта функция вообще есть:
 *
 *   * **поздний `Progress`.** Вид `Progress` состояния не меняет, но двигает
 *     кВт·ч; доставленный после расчёта, он переписал бы объём уже
 *     посчитанного сеанса — то есть цифру из чека. Такое принимается вежливо и
 *     не двигает ничего;
 *   * **расхождение со станцией.** «Начал заряжать» по сеансу, который мы
 *     закрыли отказом и по которому отпустили холд, — это машина, которая
 *     заряжается за чужой счёт. Молча двигать сеанс нельзя: случай уходит в
 *     журнал отказом, и разбирают его люди.
 */
export function planNotification(
  type: "Start" | "Progress" | "End" | "Error",
  state: RoamingSessionState,
): NotificationPlan {
  if (type === "Progress") {
    return ENDED.includes(state) ? { kind: "late" } : { kind: "apply", event: null };
  }

  const event: RoamingSessionEvent =
    type === "Start" ? "startAccepted" : type === "End" ? "cableUnplugged" : "startRejected";

  try {
    applyEvent(state, event);
  } catch (error) {
    if (error instanceof InvalidTransitionError) return { kind: "conflict" };
    throw error;
  }
  return { kind: "apply", event };
}

function accept(args: {
  module: InboundJournal["module"];
  action: string;
  sessionId: string | null;
  note?: string | null;
  additionalInfo?: string | null;
}): InboundResult {
  return {
    body: hubAcknowledgement({
      accepted: true,
      sessionId: args.sessionId,
      additionalInfo: args.additionalInfo ?? null,
    }),
    journal: {
      module: args.module,
      action: args.action,
      correlationId: args.sessionId,
      ok: true,
      error: args.note ?? null,
    },
  };
}

function refuse(args: {
  module: InboundJournal["module"];
  action: string;
  sessionId: string | null;
  code: HubStatusCode;
  /** Короткая английская строка наружу. */
  outward: string;
  /** Наши слова в журнал. */
  reason: string;
}): InboundResult {
  return {
    body: hubAcknowledgement({
      accepted: false,
      code: args.code,
      additionalInfo: args.outward,
      sessionId: args.sessionId,
    }),
    journal: {
      module: args.module,
      action: args.action,
      correlationId: args.sessionId,
      ok: false,
      error: args.reason,
    },
  };
}

/**
 * Деньги водителя на середине зарядки: тариф разъёма из каталога тем же
 * читателем, что у итоговой записи, период — измеренные кВт·ч и время, наценка
 * — ставка из снимка расчёта.
 *
 * **Нечем оценить — не повод отказать.** Зарядка идёт физически, и `Result:
 * false` заставил бы хаб повторять уведомление вечно, а кВт·ч потерялись бы.
 * Поэтому неизвестный тариф и неизвестная ставка возвращают причину словами:
 * она уходит в журнал, число в строке сеанса остаётся прежним, а уведомление
 * принимается.
 */
async function priceSoFar(args: {
  session: { startedAt: Date | null; currency: string; quote: unknown };
  note: { evseId: string; durationSec: number | null };
  energyKwh: number;
  env: Env;
  db: Db;
}): Promise<{ total?: number; reason: string | null }> {
  const { session, note, energyKwh } = args;

  const markup = markupRateOf(session.quote);
  if (markup === null) {
    return { reason: "ставки наценки в снимке расчёта нет: деньги водителя не пересчитаны" };
  }

  let breakdown;
  try {
    const tariff = await readTariffForEvse(
      { hubId: PRIMARY_HUB_ID, evseId: note.evseId, at: new Date() },
      args.env,
      args.db,
    );
    if (tariff.currency !== session.currency) {
      // Пересчёта валют у нас нет: курс даёт эквайринг. Положить чужую валюту
      // в строку сеанса значило бы сравнить с холдом разные деньги.
      return {
        reason:
          `тариф точки в ${tariff.currency}, а сеанс в ${session.currency}: ` +
          "деньги водителя не пересчитаны",
      };
    }
    const period: ChargingPeriod = {
      startedAt: session.startedAt ?? new Date(),
      energyKwh,
      durationSec: note.durationSec ?? 0,
    };
    breakdown = priceTariff(tariff, [period]);
  } catch (error) {
    const priceUnknown =
      error instanceof UnknownEvseError ||
      error instanceof TariffUnknownError ||
      error instanceof TariffAmbiguousError;
    if (!priceUnknown) throw error;
    return { reason: `тариф точки неизвестен: ${(error as Error).message}` };
  }

  const cost = driverCost({ cpoTotal: breakdown.cpoTotal, energyKwh, markup });
  return cost === null ? { reason: "ставка наценки неизвестна" } : { total: cost.total, reason: null };
}

/** `eRoamingChargingNotification` — ход зарядки. */
export async function receiveChargingNotification(
  raw: Record<string, unknown>,
  env: Env = process.env,
  db: Db = prisma,
  deps: { send?: typeof sendEmail } = {},
): Promise<InboundResult> {
  const hubId = PRIMARY_HUB_ID;
  const action = "chargingNotification";

  let note;
  try {
    note = readChargingNotification(raw);
  } catch (error) {
    if (!(error instanceof NotificationUnusableError)) throw error;
    return refuse({
      module: "Sessions",
      action,
      sessionId: typeof raw.SessionID === "string" ? raw.SessionID : null,
      code: "022",
      outward: "Notification unusable",
      reason: `уведомление не разбирается: ${error.message}`,
    });
  }

  const session = await db.roamingSession.findUnique({
    where: { hubId_sessionId: { hubId, sessionId: note.sessionId } },
  });
  if (!session) {
    return refuse({
      module: "Sessions",
      action,
      sessionId: note.sessionId,
      code: "022",
      outward: "Unknown session",
      reason: `сеанса ${note.sessionId} у нас нет: уведомление не к чему отнести`,
    });
  }

  const plan = planNotification(note.type, session.status as RoamingSessionState);

  if (plan.kind === "conflict") {
    return refuse({
      module: "Sessions",
      action,
      sessionId: note.sessionId,
      code: "022",
      outward: "Notification conflicts with session state",
      reason:
        `станция прислала «${note.type}» по сеансу в состоянии ${session.status}: ` +
        "расхождение со станцией, разбирают люди",
    });
  }

  if (plan.kind === "late") {
    return accept({
      module: "Sessions",
      action,
      sessionId: note.sessionId,
      additionalInfo: "Session already closed",
      note: `поздний «${note.type}» по сеансу в состоянии ${session.status}: числа не тронуты`,
    });
  }

  // Объём назад не едет: уведомления приходят не по порядку, и меньший объём
  // — это старое сообщение, а не разряженная обратно батарея.
  const stored = Number(session.energyKwh);
  const energyKwh =
    note.energyKwh !== null && note.energyKwh >= stored ? note.energyKwh : undefined;

  const priced = energyKwh === undefined ? null : await priceSoFar({ session, note, energyKwh, env, db });

  const hold = Number(session.holdAmount);
  const ratio = priced?.total !== undefined && hold > 0 ? priced.total / hold : null;
  // 100 % удержания — зарядку заканчиваем мы. Событие применяется только там,
  // где машина состояний его принимает: по «кабель вынут» сеанс и так уходит
  // в завершение, и подменять это нечем.
  const exhausted = ratio !== null && ratio >= 1 && plan.event === null;

  try {
    await updateSession(
      {
        hubId,
        sessionId: note.sessionId,
        event: exhausted ? "holdExhausted" : (plan.event ?? undefined),
        energyKwh,
        driverCost: priced?.total,
        lastSeenAt: new Date(),
        closeReason: exhausted
          ? "удержание исчерпано"
          : note.type === "Error"
            ? (note.errorType ?? "station error")
            : undefined,
      },
      env,
      db,
    );
  } catch (error) {
    if (!(error instanceof UnknownSessionError)) throw error;
    return refuse({
      module: "Sessions",
      action,
      sessionId: note.sessionId,
      code: "022",
      outward: "Unknown session",
      reason: `сеанс ${note.sessionId} исчез между чтением и записью`,
    });
  }

  const warned =
    ratio !== null && ratio >= HOLD_WARN_RATIO && session.holdWarnedAt === null
      ? await warnHoldUsed(
          {
            rowId: session.id,
            sessionId: note.sessionId,
            userId: session.userId,
            currency: session.currency,
            total: priced?.total ?? 0,
            holdAmount: hold,
          },
          db,
          deps,
        )
      : null;

  return accept({
    module: "Sessions",
    action,
    sessionId: note.sessionId,
    note:
      energyKwh === undefined && note.energyKwh !== null
        ? `объём ${note.energyKwh} меньше сохранённого ${stored}: не тронут`
        : [priced?.reason ?? null, exhausted ? "удержание исчерпано: сеанс переведён в останов" : null, warned]
            .filter(Boolean)
            .join("; ") || null,
  });
}

/**
 * 80 % удержания — предупреждение водителю. Требование ТЗ, и разговор о
 * деньгах, поэтому строка в `AuditLog` обязательна.
 *
 * Отметка `holdWarnedAt` ставится **после** письма и в одной транзакции со
 * строкой журнала: отметка без письма потеряла бы предупреждение навсегда, а
 * письмо каждую минуту — то же самое, от чего отметка и заведена.
 * Не удалось отправить — отметки нет, причина уходит в журнал обмена, а
 * уведомление всё равно принимается: зарядка идёт.
 */
async function warnHoldUsed(
  input: {
    rowId: string;
    sessionId: string;
    userId: string;
    currency: string;
    total: number;
    holdAmount: number;
  },
  db: Db,
  deps: { send?: typeof sendEmail },
): Promise<string | null> {
  const send = deps.send ?? sendEmail;
  const user = await db.user.findUnique({
    where: { id: input.userId },
    select: { email: true, emailVerified: true },
  });

  const channels: string[] = [];
  try {
    if (user?.email && user.emailVerified) {
      await send({
        to: user.email,
        subject: "[Poolwatt] Удержано 80 % суммы зарядки",
        html: `
          <p>Зарядка подошла к 80 % удержанной суммы:
             ${input.total.toFixed(2)} ${input.currency} из
             ${input.holdAmount.toFixed(2)} ${input.currency}.</p>
          <p>На ста процентах мы остановим зарядку сами — заряжать дальше
             нечем.</p>
        `,
      });
      channels.push("email");
    }
    // §25 — push о деньгах. В перечень каналов попадает по итогу отправки:
    // строка `AuditLog` обязана говорить, чем водителю правда сказали.
    const push = await sendPushToUser(input.userId, {
      title: "Удержано 80 % суммы зарядки",
      body: `${input.total.toFixed(2)} ${input.currency} из ${input.holdAmount.toFixed(2)} ${input.currency}. На ста процентах зарядка остановится.`,
    });
    channels.push(...pushChannel(push));
  } catch (error) {
    return `о 80 % удержания сказать не удалось: ${(error as Error).message}`;
  }

  await db.$transaction(async (tx) => {
    await tx.roamingSession.update({
      where: { id: input.rowId },
      data: { holdWarnedAt: new Date() },
    });
    await writeAudit(tx, {
      actor: "system:roaming",
      entity: "RoamingSession",
      entityId: input.rowId,
      action: "roaming.hold.warned",
      after: {
        sessionId: input.sessionId,
        channels,
        percent: 80,
        driverCost: input.total.toFixed(2),
        holdAmount: input.holdAmount.toFixed(2),
        currency: input.currency,
      },
    });
  });

  return channels.length === 0 ? "о 80 % удержания сказать нечем: подтверждённой почты нет" : null;
}

/** `eRoamingChargeDetailRecord` — итоговая запись сеанса. */
export async function receiveChargeDetailRecord(
  raw: Record<string, unknown>,
  env: Env = process.env,
  db: Db = prisma,
): Promise<InboundResult> {
  const hubId = PRIMARY_HUB_ID;
  const action = "chargeDetailRecord";

  let measured;
  try {
    measured = toMeasuredCdr(raw as OicpChargeDetailRecord, { hubId });
  } catch (error) {
    if (!(error instanceof CdrUnusableError)) throw error;
    return refuse({
      module: "CDRs",
      action,
      sessionId: typeof raw.SessionID === "string" ? raw.SessionID : null,
      code: "022",
      outward: "CDR unusable",
      reason: `итог не разбирается: ${error.message}`,
    });
  }

  let input;
  try {
    const tariff = await readTariffForEvse(
      { hubId, evseId: measured.evseId, at: measured.endedAt },
      env,
      db,
    );
    input = toCdrInput(measured, tariff);
  } catch (error) {
    const priceUnknown =
      error instanceof UnknownEvseError ||
      error instanceof TariffUnknownError ||
      error instanceof TariffAmbiguousError ||
      error instanceof CdrPriceUnknownError;
    if (!priceUnknown) throw error;

    // Повтор здесь желателен: тариф приедет суточной выгрузкой, и следующая
    // доставка пройдёт. Списать по выдуманной сумме нельзя ни в каком случае.
    return refuse({
      module: "CDRs",
      action,
      sessionId: measured.sessionId,
      code: "022",
      outward: "Tariff unknown: cannot price this CDR yet",
      reason: `итог ${measured.cdrId} нечем оценить: ${(error as Error).message}`,
    });
  }

  const result = await ingestCdr(input, env);

  if (result.conflict) {
    // Повторять нечего: тот же номер с другим итогом разбирают люди, а не
    // следующая доставка.
    return accept({
      module: "CDRs",
      action,
      sessionId: measured.sessionId,
      additionalInfo: "Already recorded with a different total",
      note: `итог ${measured.cdrId} уже лежит с другой суммой: запись не переписана`,
    });
  }

  return accept({
    module: "CDRs",
    action,
    sessionId: measured.sessionId,
    note: result.duplicate
      ? `повторная доставка итога ${measured.cdrId}`
      : `итог ${measured.cdrId} принят, требуемое действие с деньгами: ${result.money}`,
  });
}

/**
 * `eRoamingAuthorizeStart` — станция спрашивает, можно ли начать зарядку по
 * этому токену.
 *
 * **Сегодня ответ «нет» всегда, и это не заглушка.** Причины две, обе внешние:
 *
 *   1. карт и контрактов мы не выдали ни одного. Привязка карты к учётке —
 *      отдельная работа шага 1.2, а «RFID в MVP» — вопрос владельцу. Контракт
 *      строится из id учётки односторонней свёрткой (`evcoIdFor`), обратно она
 *      не разворачивается, а реестра выданных токенов в базе нет;
 *   2. удержать деньги нечем: `acquiring()` отвечает `ACQUIRING_NOT_BUILT`.
 *      Сказать станции «да» значит обещать оплату, которой нечем быть.
 *
 * Поэтому функция не ходит в базу вовсе — ходить некуда. Обе причины уходят в
 * журнал; наружу идёт короткое «токен нам неизвестен».
 */
export function receiveAuthorizeStart(
  raw: Record<string, unknown>,
  env: Env = process.env,
): InboundResult {
  const action = "authorizeStart";
  const providerId = providerIdOf(env);
  // Своего `SessionID` станция может не прислать: тогда сеанс называем мы, и
  // этим именем он будет называться во всех следующих сообщениях.
  const sessionId =
    typeof raw.SessionID === "string" && raw.SessionID.trim() ? raw.SessionID.trim() : randomUUID();

  const deny = (code: HubStatusCode, outward: string, reason: string): InboundResult => ({
    body: authorizationStart({
      authorized: false,
      sessionId,
      providerId,
      code,
      additionalInfo: outward,
    }),
    journal: { module: "Authorization", action, correlationId: sessionId, ok: false, error: reason },
  });

  const identification =
    raw.Identification && typeof raw.Identification === "object"
      ? (raw.Identification as Record<string, unknown>)
      : null;
  if (!identification) {
    return deny("022", "Identification missing", "в запросе нет Identification: опознавать нечего");
  }

  const rfid = identification.RFIDMifareFamilyIdentification as
    | Record<string, unknown>
    | undefined;
  const remote = identification.RemoteIdentification as Record<string, unknown> | undefined;

  // Почему эквайринг называется в каждом отказе: когда реестр токенов появится,
  // следующим препятствием станет он, и видно это должно быть заранее.
  const money = acquiring(env);
  const moneyNote = money.ok ? "" : `; удержать деньги нечем — ${money.code}`;

  if (rfid && typeof rfid.UID === "string") {
    let uid: string;
    try {
      uid = normalizeRfidUid(rfid.UID);
    } catch (error) {
      return deny("022", "UID malformed", `UID не похож на UID: ${(error as Error).message}`);
    }
    return deny(
      "102",
      "Token unknown to Poolwatt",
      `карта ${uid} не выдана: реестра выданных токенов нет (привязка карты — шаг 1.2, ` +
        `«RFID в MVP» — вопрос владельцу)${moneyNote}`,
    );
  }

  if (remote && typeof remote.EvcoID === "string") {
    const evcoId = remote.EvcoID.trim().toUpperCase();
    const ours = providerId.replace("-", "");
    if (!evcoId.startsWith(ours)) {
      return deny(
        "019",
        "Contract belongs to another provider",
        `контракт ${evcoId} не нашего провайдера (${providerId}): отвечать за него не нам`,
      );
    }
    return deny(
      "210",
      "Token unknown to Poolwatt",
      `контракт ${evcoId} подтвердить нечем: реестра выданных токенов нет (шаг 1.2)${moneyNote}`,
    );
  }

  return deny(
    "022",
    "Identification type not supported",
    `вид опознания не поддержан: ${Object.keys(identification).join(", ") || "<пусто>"}`,
  );
}
