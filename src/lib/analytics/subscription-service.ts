// Подписка на аналитику: заявка, решение оператора, срок и учёт обращений
// (этап 5, часть «в» единого ТЗ).
//
// Пока эквайринга нет (`analyticsBillingOpen` закрыт), подписка выдаётся
// оператором по заявке — тем же путём, которым идёт листинг. Это не упрощение:
// записать «оплачено» без провайдера платежей значило бы записать платёж,
// которого не было, а правило 5 этого не допускает.

import { Prisma } from "@prisma/client";
import type { AnalyticsSubscription, AnalyticsSubscriptionStatus } from "@prisma/client";

import { prisma } from "@/lib/prisma";

import {
  analyticsPlan,
  isAnalyticsPlanKey,
  type AnalyticsPlan,
  type AnalyticsPlanKey,
} from "./plans";

export class AnalyticsSubscriptionError extends Error {}
/** Предел плана на сутки выбран: это 429, а не 400. */
export class AnalyticsQuotaError extends Error {}

const MAX_NOTE = 2000;
const MAX_DAYS = 3650;

/** Начало текущих суток в UTC — та же сетка, что у карты энергии. */
export function dayStart(now = new Date()): Date {
  const day = new Date(now);
  day.setUTCHours(0, 0, 0, 0);
  return day;
}

export interface ActiveSubscription {
  id: string;
  plan: AnalyticsPlan;
  limits: AnalyticsPlan;
  expiresAt: Date | null;
}

/**
 * Заявка на подписку. Вторая при открытой отказывает: иначе предел обращений
 * удваивался бы второй заявкой.
 */
export async function requestSubscription(
  userId: string,
  plan: AnalyticsPlanKey,
  note: string | null,
): Promise<AnalyticsSubscription> {
  if (!isAnalyticsPlanKey(plan)) {
    throw new AnalyticsSubscriptionError(`unknown analytics plan: ${plan}`);
  }
  const text = note?.trim() ?? "";
  if (text.length > MAX_NOTE) {
    throw new AnalyticsSubscriptionError("note is too long");
  }

  const open = await prisma.analyticsSubscription.findFirst({
    where: { userId, status: { in: ["REQUESTED", "ACTIVE"] } },
  });
  if (open) {
    throw new AnalyticsSubscriptionError(
      open.status === "ACTIVE"
        ? "you already have an analytics subscription"
        : "your request is already waiting for a decision",
    );
  }

  try {
    return await prisma.analyticsSubscription.create({
      data: { userId, plan, note: text === "" ? null : text },
    });
  } catch (error) {
    // Гонка двух заявок разрешается частичным уникальным индексом в базе, а
    // не проверкой выше: проверка — это вежливое сообщение, индекс — правило.
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      throw new AnalyticsSubscriptionError("your request is already waiting for a decision");
    }
    throw error;
  }
}

export interface Decision {
  decision: "approve" | "reject";
  /** Срок доступа в сутках; нужен только при «выдать». */
  days?: number;
  note?: string | null;
}

/**
 * Запись решения в журнал администраторов. Служба её не делает сама и не
 * может: `admin-log` читает адрес клиента, а сторож
 * `client-address-imports.test.ts` пускает такой импорт только к границе
 * запроса — страницам админки, её маршрутам и скриптам. Поэтому строку пишет
 * тот, кто решение принял, и пишет **внутри этой транзакции**: решение без
 * строки — ровно то, чего ред. 7 не допускает, а запись после транзакции
 * оставляла бы окно, в котором решение есть, а строки нет.
 */
export type DecisionLogger = (
  tx: Prisma.TransactionClient,
  rows: {
    before: AnalyticsSubscription;
    after: AnalyticsSubscription;
    details: { decision: string; days: number | null; plan: string };
  },
) => Promise<void>;

/**
 * Решение оператора. Строка в `AdminAuditLog` пишется в той же транзакции:
 * решение без строки — ровно то, чего ред. 7 не допускает.
 */
export async function decideSubscription(
  adminId: string,
  id: string,
  decision: Decision,
  log?: DecisionLogger,
): Promise<AnalyticsSubscription> {
  const note = decision.note?.trim() || null;
  if (note && note.length > MAX_NOTE) {
    throw new AnalyticsSubscriptionError("note is too long");
  }
  let days = 0;
  if (decision.decision === "approve") {
    days = Math.trunc(decision.days ?? 0);
    if (!Number.isFinite(days) || days < 1 || days > MAX_DAYS) {
      throw new AnalyticsSubscriptionError("a subscription needs a length in days");
    }
  }

  return prisma.$transaction(async (tx) => {
    const before = await tx.analyticsSubscription.findUnique({ where: { id } });
    if (!before) throw new AnalyticsSubscriptionError("no such subscription");
    if (before.status !== "REQUESTED") {
      throw new AnalyticsSubscriptionError("this request has already been decided");
    }

    const now = new Date();
    const after = await tx.analyticsSubscription.update({
      where: { id },
      data: {
        status: decision.decision === "approve" ? "ACTIVE" : "REJECTED",
        decidedAt: now,
        decidedById: adminId,
        decisionNote: note,
        expiresAt:
          decision.decision === "approve"
            ? new Date(now.getTime() + days * 24 * 3_600_000)
            : null,
      },
    });

    if (log) {
      await log(tx, {
        before,
        after,
        details: {
          decision: decision.decision,
          days: decision.decision === "approve" ? days : null,
          plan: before.plan,
        },
      });
    }

    return after;
  });
}

/**
 * Действующая подписка или `null`. Просроченная не действует сразу, не дожидаясь
 * уборки: срок — это срок, а не пометка, которую кто-то однажды проставит.
 */
export async function activeSubscription(
  userId: string,
  now = new Date(),
): Promise<ActiveSubscription | null> {
  const row = await prisma.analyticsSubscription.findFirst({
    where: { userId, status: "ACTIVE" },
    orderBy: { decidedAt: "desc" },
  });
  if (!row) return null;
  if (row.expiresAt && row.expiresAt.getTime() <= now.getTime()) return null;
  if (!isAnalyticsPlanKey(row.plan)) return null;

  const plan = analyticsPlan(row.plan);
  return { id: row.id, plan, limits: plan, expiresAt: row.expiresAt };
}

/** Дописать `EXPIRED` тем, у кого срок вышел. Зовёт воркер. */
export async function expireSubscriptions(now = new Date()): Promise<number> {
  const result = await prisma.analyticsSubscription.updateMany({
    where: { status: "ACTIVE", expiresAt: { lte: now } },
    data: { status: "EXPIRED" },
  });
  return result.count;
}

export interface UsageResult {
  used: number;
  left: number;
}

/**
 * Засчитать обращение. Проверка и приращение — один шаг в базе
 * (`UPDATE … WHERE requests < предел`), поэтому два одновременных запроса на
 * границе предела не проходят оба.
 */
export async function chargeRequest(
  subscriptionId: string,
  plan: AnalyticsPlanKey,
  now = new Date(),
): Promise<UsageResult> {
  const limit = analyticsPlan(plan).dailyRequests;
  const day = dayStart(now);

  // Строка суток заводится, если её ещё нет; гонка двух первых обращений
  // гасится уникальностью пары (подписка, сутки).
  try {
    await prisma.analyticsUsage.create({
      data: { subscriptionId, day, requests: 0 },
    });
  } catch (error) {
    if (
      !(error instanceof Prisma.PrismaClientKnownRequestError) ||
      error.code !== "P2002"
    ) {
      throw error;
    }
  }

  const rows = await prisma.$queryRaw<{ requests: number }[]>`
    UPDATE "AnalyticsUsage"
       SET "requests" = "requests" + 1
     WHERE "subscriptionId" = ${subscriptionId}
       AND "day" = ${day}
       AND "requests" < ${limit}
    RETURNING "requests"
  `;
  const used = rows[0]?.requests;
  if (used === undefined) {
    throw new AnalyticsQuotaError(`daily limit of ${limit} requests is used up`);
  }
  return { used: Number(used), left: limit - Number(used) };
}

export interface QueueRow {
  id: string;
  userId: string;
  username: string;
  plan: string;
  status: AnalyticsSubscriptionStatus;
  note: string | null;
  requestedAt: Date;
  decidedAt: Date | null;
  expiresAt: Date | null;
}

/**
 * Очередь оператора: сначала то, что ждёт решения, потом остальное. Решение
 * без очереди — это решение, до которого никто не дошёл.
 */
export async function readSubscriptionQueue(limit = 200): Promise<QueueRow[]> {
  const rows = await prisma.analyticsSubscription.findMany({
    orderBy: [{ status: "asc" }, { requestedAt: "asc" }],
    take: limit,
    include: { user: { select: { username: true } } },
  });
  const order: Record<AnalyticsSubscriptionStatus, number> = {
    REQUESTED: 0,
    ACTIVE: 1,
    EXPIRED: 2,
    REJECTED: 3,
  };
  return rows
    .map((row) => ({
      id: row.id,
      userId: row.userId,
      username: row.user.username,
      plan: row.plan,
      status: row.status,
      note: row.note,
      requestedAt: row.requestedAt,
      decidedAt: row.decidedAt,
      expiresAt: row.expiresAt,
    }))
    .sort(
      (a, b) =>
        order[a.status] - order[b.status] ||
        a.requestedAt.getTime() - b.requestedAt.getTime(),
    );
}
