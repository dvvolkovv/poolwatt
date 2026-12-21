// Память роумингового сеанса: старт, ход зарядки и итоговая запись CDR.
//
// Идемпотентность, которую ТЗ требует по `session_id` и `cdr_id`, держат
// уникальные индексы базы, а не проверка «сначала найти, потом вставить»:
// между «найти» и «вставить» есть окно, а второе списание по одному сеансу —
// это деньги водителя. Поэтому вставка делается прямо, а уже `P2002` читается
// как «это второе сообщение о том же самом».
//
// Деньги здесь не двигаются ни на цент. Приём CDR возвращает **требуемое**
// действие (`capture`, `none`), а исполняет его платёжный контур через
// `payment-port.ts` — эквайринга у нас нет, и гейт `cryptoAcquiringOpen`
// закрыт.
//
// Деньги сеанса — деньги водителя: цена оператора плюс наценка Poolwatt
// (`driver-cost.ts`). Цена оператора живёт в `RoamingCdr.cpoTotal`, и
// сравнивать её с удержанием нельзя никогда: в удержании наценка уже есть.

import { Prisma, type PrismaClient, type RoamingCdr, type RoamingSession } from "@prisma/client";

import { writeAudit } from "@/lib/exchange/audit";
import { assertHubRoamingOpen } from "@/lib/exchange/gates";
import { prisma } from "@/lib/prisma";

import { driverCost, markupRateOf } from "./driver-cost";

import {
  type MoneyAction,
  type RoamingSessionEvent,
  type RoamingSessionState,
  applyEvent,
} from "./session-state";

type Db = PrismaClient | Prisma.TransactionClient;
type Env = Record<string, string | undefined>;

const UNIQUE_VIOLATION = "P2002";

function isUniqueViolation(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError && error.code === UNIQUE_VIOLATION
  );
}

export type OpenSessionInput = {
  hubId: string;
  sessionId: string;
  userId: string;
  evseId: string;
  evseRowId?: string | null;
  partyRowId?: string | null;
  currency?: string;
  holdAmount?: number;
  /** Снимок расчёта до старта — что водитель видел, когда соглашался. */
  quote?: unknown;
  authorizationRef?: string | null;
};

export type OpenSessionResult = {
  session: RoamingSession;
  /** Повторная доставка того же старта. */
  duplicate: boolean;
};

export async function openSession(
  input: OpenSessionInput,
  env: Env = process.env,
  db: Db = prisma,
): Promise<OpenSessionResult> {
  assertHubRoamingOpen(env);

  try {
    const session = await db.roamingSession.create({
      data: {
        hubId: input.hubId,
        sessionId: input.sessionId,
        userId: input.userId,
        evseId: input.evseId,
        evseRowId: input.evseRowId ?? null,
        partyRowId: input.partyRowId ?? null,
        currency: input.currency ?? "EUR",
        holdAmount: input.holdAmount ?? 0,
        quote: (input.quote ?? {}) as Prisma.InputJsonValue,
        authorizationRef: input.authorizationRef ?? null,
        status: "STARTING",
      },
    });
    return { session, duplicate: false };
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    const existing = await db.roamingSession.findUnique({
      where: { hubId_sessionId: { hubId: input.hubId, sessionId: input.sessionId } },
    });
    if (!existing) throw error;
    return { session: existing, duplicate: true };
  }
}

export type UpdateSessionInput = {
  hubId: string;
  sessionId: string;
  event?: RoamingSessionEvent;
  energyKwh?: number;
  driverCost?: number;
  lastSeenAt?: Date;
  closeReason?: string | null;
};

export class UnknownSessionError extends Error {}

/** Состояния, после которых сеанс закончен и время окончания проставлено. */
const ENDED: readonly RoamingSessionState[] = ["COMPLETED", "SETTLED", "FAILED"];

export async function updateSession(
  input: UpdateSessionInput,
  env: Env = process.env,
  db: Db = prisma,
): Promise<RoamingSession> {
  assertHubRoamingOpen(env);

  const session = await db.roamingSession.findUnique({
    where: { hubId_sessionId: { hubId: input.hubId, sessionId: input.sessionId } },
  });
  if (!session) {
    throw new UnknownSessionError(`Сеанс ${input.sessionId} неизвестен`);
  }

  const data: Prisma.RoamingSessionUpdateInput = {};
  if (input.energyKwh !== undefined) data.energyKwh = input.energyKwh;
  if (input.driverCost !== undefined) data.driverCost = input.driverCost;
  data.lastSeenAt = input.lastSeenAt ?? new Date();
  if (input.closeReason !== undefined) data.closeReason = input.closeReason;

  if (input.event) {
    const next = applyEvent(session.status as RoamingSessionState, input.event);
    data.status = next.state;
    if (next.state === "CHARGING" && !session.startedAt) data.startedAt = new Date();
    if (ENDED.includes(next.state) && !session.endedAt) data.endedAt = new Date();
  }

  return db.roamingSession.update({ where: { id: session.id }, data });
}

export type CdrInput = {
  hubId: string;
  cdrId: string;
  sessionId?: string | null;
  evseId: string;
  currency: string;
  totalEnergyKwh: number;
  totalTimeSec: number;
  totalParkingSec?: number;
  /** Итог CPO — основание списания. */
  cpoTotal: number;
  vatAmount?: number | null;
  periods: unknown;
  /**
   * Разбивка нашего движка по этим периодам. В OICP оператор сумм не присылает
   * вовсе, поэтому строка расчёта — единственное, по чему потом разбирают спор.
   */
  breakdown?: unknown;
  startedAt: Date;
  endedAt: Date;
};

export type CdrResult = {
  cdr: RoamingCdr;
  session: RoamingSession | null;
  /** Повторная доставка того же CDR с тем же итогом. */
  duplicate: boolean;
  /** Тот же `cdr_id`, но итог другой: запись не переписана, разбирают люди. */
  conflict: boolean;
  /** Что должен сделать платёжный контур. */
  money: MoneyAction;
};

/**
 * Довести сеанс до `COMPLETED`, прежде чем применять событие CDR. CDR — это
 * доказательство, что зарядка состоялась и кончилась; хаб вправе не прислать
 * ни «старт принят», ни «сеанс закончен», и ждать их, имея на руках итог,
 * незачем.
 *
 * Исключение — `FAILED`: мы уже сказали водителю, что старт не удался, и
 * холд отпустили. Переписывать это по CDR нельзя — такое расхождение
 * разбирают люди, а не программа.
 */
function pathToCompleted(state: RoamingSessionState): RoamingSessionEvent[] {
  if (state === "STARTING") return ["startAccepted", "cableUnplugged"];
  if (state === "CHARGING") return ["cableUnplugged"];
  if (state === "STOPPING") return ["sessionEnded"];
  return [];
}

function sameCdr(existing: RoamingCdr, input: CdrInput): boolean {
  return (
    existing.currency === input.currency &&
    existing.cpoTotal.equals(new Prisma.Decimal(input.cpoTotal)) &&
    existing.totalEnergyKwh.equals(new Prisma.Decimal(input.totalEnergyKwh)) &&
    existing.totalTimeSec === input.totalTimeSec
  );
}

/**
 * Принять итоговую запись сеанса. Всё — в одной транзакции: сама запись,
 * состояние сеанса и строка журнала. Иначе бывает CDR без следа в журнале или
 * след о списании, которого не было.
 */
export async function ingestCdr(input: CdrInput, env: Env = process.env): Promise<CdrResult> {
  assertHubRoamingOpen(env);

  const actor = `hub:${input.hubId}`;

  try {
    return await prisma.$transaction(async (tx) => {
      const session = input.sessionId
        ? await tx.roamingSession.findUnique({
            where: { hubId_sessionId: { hubId: input.hubId, sessionId: input.sessionId } },
          })
        : null;

      const cdr = await tx.roamingCdr.create({
        data: {
          hubId: input.hubId,
          cdrId: input.cdrId,
          sessionId: input.sessionId ?? null,
          sessionRowId: session?.id ?? null,
          evseId: input.evseId,
          currency: input.currency,
          totalEnergyKwh: input.totalEnergyKwh,
          totalTimeSec: input.totalTimeSec,
          totalParkingSec: input.totalParkingSec ?? 0,
          cpoTotal: input.cpoTotal,
          vatAmount: input.vatAmount ?? null,
          periods: (input.periods ?? []) as Prisma.InputJsonValue,
          breakdown: (input.breakdown ?? null) as Prisma.InputJsonValue,
          startedAt: input.startedAt,
          endedAt: input.endedAt,
        },
      });

      let updated: RoamingSession | null = session;
      let money: MoneyAction = "none";
      let cost: { markupTotal: number; total: number } | null = null;

      if (session && session.status !== "FAILED") {
        let state = session.status as RoamingSessionState;
        for (const step of pathToCompleted(state)) {
          state = applyEvent(state, step).state;
        }
        // Решение «уложились в холд или нет» принимается в деньгах водителя:
        // в холде наценка уже есть, и сравнивать с ним цену оператора значит
        // списывать холд там, где чек по той же записи показывает долг.
        cost = driverCost({
          cpoTotal: input.cpoTotal,
          energyKwh: input.totalEnergyKwh,
          markup: markupRateOf(session.quote),
        });
        // Ставки нет — сравниваем тем, что есть. Занизить списание — долг,
        // который мы знаем; отказаться принять итог значит оставить сеанс
        // висеть навсегда.
        const decided = cost === null ? input.cpoTotal : cost.total;
        const overHold = new Prisma.Decimal(decided).greaterThan(session.holdAmount);
        const next = applyEvent(state, overHold ? "cdrOverHold" : "cdrWithinHold");
        money = next.money;

        updated = await tx.roamingSession.update({
          where: { id: session.id },
          data: {
            status: next.state,
            endedAt: session.endedAt ?? input.endedAt,
            energyKwh: input.totalEnergyKwh,
            driverCost: cost === null ? null : cost.total,
          },
        });
      }

      await writeAudit(tx, {
        actor,
        entity: "RoamingCdr",
        entityId: cdr.id,
        action: "roaming.cdr.received",
        after: {
          cdrId: input.cdrId,
          sessionId: input.sessionId ?? null,
          cpoTotal: String(input.cpoTotal),
          // Оба числа: по деньгам водителя принято решение, цена оператора
          // объясняет, из чего они сложились.
          driverCost: cost === null ? null : String(cost.total),
          markupUnknown: cost === null,
          currency: input.currency,
          energyKwh: String(input.totalEnergyKwh),
          money,
          sessionStatus: updated?.status ?? null,
          afterFailure: session?.status === "FAILED",
        },
      });

      return { cdr, session: updated, duplicate: false, conflict: false, money };
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;

    const existing = await prisma.roamingCdr.findUnique({
      where: { hubId_cdrId: { hubId: input.hubId, cdrId: input.cdrId } },
    });
    if (!existing) throw error;

    const session = existing.sessionRowId
      ? await prisma.roamingSession.findUnique({ where: { id: existing.sessionRowId } })
      : null;

    if (sameCdr(existing, input)) {
      // Обычная повторная доставка: ответ прежний, второй строки нет.
      return { cdr: existing, session, duplicate: true, conflict: false, money: "none" };
    }

    // Тот же номер, другой итог. По OCPI исправление CPO приходит новым
    // `cdr_id`, поэтому молча подменить основание списания нельзя: первая
    // запись остаётся, расхождение уходит в журнал.
    await writeAudit(prisma, {
      actor,
      entity: "RoamingCdr",
      entityId: existing.id,
      action: "roaming.cdr.conflict",
      before: {
        cpoTotal: existing.cpoTotal.toString(),
        currency: existing.currency,
        energyKwh: existing.totalEnergyKwh.toString(),
      },
      after: {
        cpoTotal: String(input.cpoTotal),
        currency: input.currency,
        energyKwh: String(input.totalEnergyKwh),
      },
    });

    return { cdr: existing, session, duplicate: false, conflict: true, money: "none" };
  }
}
