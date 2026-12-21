// Сроки роумингового сеанса в деле — задача 1.1.10 этапа 1.
//
// Что делать по сроку, отвечает машина состояний (`dueActions`): 60 секунд без
// ответа станции — отменить старт, 24 часа без итоговой записи — сказать
// водителю, 48 часов — обратиться к оператору. До сегодня спрашивать её было
// некому, и сеанс, который станция бросила без ответа, висел в STARTING вечно.
//
// Три правила этого файла:
//
//   * **время берётся у базы, а не у процесса.** Уехавшие на минуту часы воркера
//     отменили бы старт, который ещё идёт. Сравниваются две величины одних
//     часов — тех, по которым проставлены `createdAt` и `endedAt`;
//   * **«уже сказали» — состояние сеанса, а не догадка.** Отметки
//     `delayNoticeAt` и `hubEscalatedAt` живут в строке сеанса, иначе прогон
//     каждую минуту слал бы водителю одно и то же письмо;
//   * **на 48 часах холд не отпускается.** Это прямое требование ТЗ: сумма
//     остаётся в холде, потому что отдать чужую энергию даром хуже, чем
//     подержать деньги ещё сутки.

import type { Prisma, PrismaClient } from "@prisma/client";

import { writeAudit } from "@/lib/exchange/audit";
import { sendEmail } from "@/lib/email";
import { hubRoamingOpen } from "@/lib/exchange/gates";
import { pushChannel, sendPushToUser } from "@/lib/push/send";
import { prisma } from "@/lib/prisma";

import { acquiring } from "./payment-port";
import {
  type DueAction,
  type RoamingSessionState,
  dueActions,
} from "./session-state";
import { updateSession } from "./session-store";

type Db = PrismaClient | Prisma.TransactionClient;
type Env = Record<string, string | undefined>;

/** Что нужно знать о сеансе, чтобы решить, не вышел ли срок. */
export type DeadlineRow = {
  id: string;
  sessionId: string;
  status: RoamingSessionState;
  createdAt: Date;
  endedAt: Date | null;
  updatedAt: Date;
  delayNoticeAt: Date | null;
  hubEscalatedAt: Date | null;
  stopCommandAt: Date | null;
  hasCdr: boolean;
};

/**
 * С какого момента считается срок. У начатого сеанса — с заведения строки:
 * команда станции ушла тогда же. У завершённого — с конца зарядки, а если его
 * нет, то с последней правки строки: «сейчас» означало бы, что срок не
 * наступит никогда.
 */
export function sinceFor(row: DeadlineRow): Date {
  if (row.status === "COMPLETED") return row.endedAt ?? row.updatedAt;
  return row.createdAt;
}

/** Что по этому сеансу ещё не сделано. Пусто — значит ничего не должны. */
export function pendingActions(row: DeadlineRow, now: Date): DueAction[] {
  // Итог пришёл — сроки сеанса кончились, о чём бы ни говорили часы.
  if (row.hasCdr) return [];

  // Останов часов не ждёт: решение остановить уже принято приёмником
  // уведомлений, осталось сказать об этом хабу. Отметка — чтобы сказать один
  // раз: повтор команды меняет мир.
  if (row.status === "STOPPING") {
    return row.stopCommandAt === null ? ["sendStop"] : [];
  }

  const due = dueActions({ state: row.status, since: sinceFor(row) }, now);

  return due.filter((action) => {
    if (action === "notifyDelay") return row.delayNoticeAt === null;
    if (action === "askHub") return row.hubEscalatedAt === null;
    return true;
  });
}

export type DeadlineReport = {
  /** Время базы, по которому считался этот прогон. */
  now: Date;
  cancelled: string[];
  notified: string[];
  escalated: string[];
  failed: { sessionId: string; action: DueAction; reason: string }[];
};

/** Время той же базы, где лежат сеансы. */
export async function databaseNow(db: Db = prisma): Promise<Date> {
  const rows = await db.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
  return rows[0].now;
}

/**
 * Состояния, у которых сроки вообще бывают. STOPPING сюда не входит: команду
 * остановки шлёт адаптер (`oicp/stop-commands.ts`), потому что ядро шлюза
 * знает про протокол ровно один раз — так обещает документ архитектуры.
 */
const WATCHED: RoamingSessionState[] = ["STARTING", "COMPLETED"];

const BASE = process.env.NEXTAUTH_URL ?? "https://poolwatt.com";

export async function runSessionDeadlines(
  env: Env = process.env,
  deps: { send?: typeof sendEmail } = {},
): Promise<DeadlineReport> {
  const now = await databaseNow();
  const report: DeadlineReport = {
    now,
    cancelled: [],
    notified: [],
    escalated: [],
    failed: [],
  };

  // При закрытом гейте память сеанса сама отказывается двигать строки
  // (`updateSession`), и живых сеансов при нём не заводится. Закрой владелец
  // гейт посреди зарядки — такие сеансы разбираются руками; у закрытия гейта в
  // любом случае есть человек.
  if (!hubRoamingOpen(env)) return report;

  const rows = await prisma.roamingSession.findMany({
    where: { status: { in: WATCHED } },
    select: {
      id: true,
      hubId: true,
      sessionId: true,
      status: true,
      userId: true,
      createdAt: true,
      updatedAt: true,
      endedAt: true,
      delayNoticeAt: true,
      hubEscalatedAt: true,
      stopCommandAt: true,
      cdr: { select: { id: true } },
      hold: { select: { id: true, status: true } },
    },
    orderBy: { createdAt: "asc" },
  });

  for (const row of rows) {
    const actions = pendingActions(
      {
        id: row.id,
        sessionId: row.sessionId,
        status: row.status as RoamingSessionState,
        createdAt: row.createdAt,
        endedAt: row.endedAt,
        updatedAt: row.updatedAt,
        delayNoticeAt: row.delayNoticeAt,
        hubEscalatedAt: row.hubEscalatedAt,
        stopCommandAt: row.stopCommandAt,
        hasCdr: row.cdr !== null,
      },
      now,
    );

    for (const action of actions) {
      try {
        if (action === "cancelAndRelease") {
          await cancelStart({ hubId: row.hubId, sessionId: row.sessionId, rowId: row.id }, env);
          report.cancelled.push(row.sessionId);
        } else if (action === "notifyDelay") {
          await noticeDelay({ rowId: row.id, sessionId: row.sessionId, userId: row.userId }, deps);
          report.notified.push(row.sessionId);
        } else if (action === "askHub") {
          await askOperator({ rowId: row.id, sessionId: row.sessionId }, row.hold);
          report.escalated.push(row.sessionId);
        }
      } catch (error) {
        // Один сеанс не отменяет остальных: следующая минута попробует снова.
        report.failed.push({
          sessionId: row.sessionId,
          action,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  return report;
}

/**
 * 60 секунд без ответа станции. Сеанс уходит в FAILED, и делается **попытка**
 * отпустить холд: исполнителя у платёжного контура нет, поэтому деньги не
 * двигаются, а в журнал ложится строка «отпустить нечем» с кодом. Это не то же
 * самое, что «отпустили»: по журналу видно, что деньги остались у эквайринга,
 * которого нет.
 */
async function cancelStart(
  input: { hubId: string; sessionId: string; rowId: string },
  env: Env,
): Promise<void> {
  await updateSession(
    {
      hubId: input.hubId,
      sessionId: input.sessionId,
      event: "timeout",
      closeReason: "станция не ответила на команду старта за 60 секунд",
    },
    env,
  );

  const money = acquiring(env);
  await writeAudit(prisma, {
    actor: "system:roaming",
    entity: "RoamingSession",
    entityId: input.rowId,
    action: money.ok ? "roaming.session.timeout" : "roaming.session.timeout.hold-not-released",
    after: {
      sessionId: input.sessionId,
      reason: "станция молчала 60 секунд",
      holdRelease: money.ok ? "исполнено платёжным контуром" : money.code,
    },
  });
}

/** 24 часа без итоговой записи: «оператор ещё не прислал итог». */
async function noticeDelay(
  input: { rowId: string; sessionId: string; userId: string },
  deps: { send?: typeof sendEmail },
): Promise<void> {
  const send = deps.send ?? sendEmail;
  const user = await prisma.user.findUnique({
    where: { id: input.userId },
    select: { email: true, emailVerified: true },
  });

  const channels: string[] = [];
  if (user?.email && user.emailVerified) {
    await send({
      to: user.email,
      subject: "[Poolwatt] Оператор ещё не прислал итог зарядки",
      html: `
        <p>Зарядка закончилась больше суток назад, а оператор станции всё ещё не
           прислал итоговую запись.</p>
        <p>Сумма остаётся удержанной и не списана: списываем только по итогу
           оператора.</p>
        <p><a href="${BASE}/ru/app/roaming/s/${input.rowId}">Открыть зарядку</a></p>
      `,
    });
    channels.push("email");
  }
  // §25 — push водителю. В перечень каналов он попадает по итогу отправки:
  // при закрытом гейте отправитель отвечает «не отправляли», а не падает.
  const push = await sendPushToUser(input.userId, {
    title: "Оператор ещё не прислал итог зарядки",
    body: "Сумма остаётся удержанной и не списана: списываем только по итогу оператора.",
    url: `${BASE}/ru/app/roaming/s/${input.rowId}`,
  });
  channels.push(...pushChannel(push));

  await prisma.$transaction(async (tx) => {
    await tx.roamingSession.update({
      where: { id: input.rowId },
      data: { delayNoticeAt: new Date() },
    });
    await writeAudit(tx, {
      actor: "system:roaming",
      entity: "RoamingSession",
      entityId: input.rowId,
      action: "roaming.cdr.delay.notified",
      after: { sessionId: input.sessionId, channels, hours: 24 },
    });
  });
}

/**
 * 48 часов: обращение к оператору. Адреса «пришлите итог» в OICP нет ни одного,
 * поэтому исполняется то, что можно исполнить: отметка в строке сеанса и строка
 * в журнале, по которой поддержка видит, с чем идти к хабу руками.
 *
 * Холд **не отпускается** — прямое требование ТЗ. Состояние холда в строку
 * журнала кладётся как есть: по ней видно, что деньги не трогали.
 */
async function askOperator(
  input: { rowId: string; sessionId: string },
  hold: { id: string; status: string } | null,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await tx.roamingSession.update({
      where: { id: input.rowId },
      data: { hubEscalatedAt: new Date() },
    });
    await writeAudit(tx, {
      actor: "system:roaming",
      entity: "RoamingSession",
      entityId: input.rowId,
      action: "roaming.cdr.escalated",
      after: {
        sessionId: input.sessionId,
        hours: 48,
        hold: hold ? { id: hold.id, status: hold.status } : null,
        note: "итог запрошен у оператора; сумма остаётся в холде",
      },
    });
  });
}
