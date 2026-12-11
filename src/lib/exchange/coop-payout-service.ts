// Выплаты кооператива — ТЗ §21, §16.10 («доход делится пропорционально
// паям»), §15 (ключ идемпотентности), §16.11 (журнал).
//
// До 2026-12-11 `recordPayout` считал расклад и не двигал ни одного цента:
// `CoopPayoutAllocation.paidAt` не ставил никто, и позвать расчёт было
// нельзя — ни страницы, ни метода у него не было. Здесь выплата становится
// двухшаговой: расклад застывает, исполнение делает исполнитель
// (`coop-payout.ts`), и исполнителя можно заменить смарт-контрактом, не
// трогая расклад.

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { Db } from "./audit";
import { writeAudit } from "./audit";
import { distributeIncome, sharePercent } from "./coop";
import { assertCoopChair } from "./coop-service";
import {
  executorFor,
  payoutReference,
  payoutStatusFrom,
  type PayoutInstruction,
  type PayoutRail,
  type PayoutStatus,
} from "./coop-payout";
import { assertCoopPayoutContractOpen } from "./gates";
import { num } from "./decimal";
import { roundMoney } from "./precision";
import { getOrCreateWallet } from "./wallet-service";

/** Повтор с тем же ключом, пока первый запрос ещё не закончился (§15). */
export class PayoutInFlightError extends Error {}

/**
 * Касса кооператива — кошелёк владельца компании в зоне кооператива.
 *
 * Это не новая касса: туда же приходит выручка от продажи выработки объектов
 * кооператива и туда же выпускаются токены (`telemetry-service.ts`).
 */
export async function coopTreasuryWallet(coopId: string, db: Db = prisma) {
  const coop = await db.cooperative.findUniqueOrThrow({
    where: { id: coopId },
    include: { company: { select: { ownerUserId: true } } },
  });
  // Касса — кошелёк владельца компании. Компания без владельца (его аккаунт
  // удалён, §10) выплатить не может: платить из ничьего кошелька нельзя.
  if (!coop.company.ownerUserId) {
    throw new Error("The cooperative company has no owner, so it has no treasury");
  }
  return getOrCreateWallet(coop.company.ownerUserId, coop.zoneId, db);
}

/**
 * Хватает ли в кассе. Касса уже под `FOR UPDATE`, поэтому цифра не изменится
 * до конца транзакции.
 *
 * Зовётся из обоих путей — и при расчёте, и при доплате позже. Доплата без
 * этой проверки загоняла кошелёк кассы в минус: между расчётом и доплатой
 * деньги могли уйти на заявки биржи, а `debitFiat` просто уменьшает число.
 */
async function assertTreasuryCovers(
  tx: Db,
  treasuryWalletId: string,
  amount: number,
  currency: string,
): Promise<void> {
  const fresh = await tx.wallet.findUniqueOrThrow({ where: { id: treasuryWalletId } });
  const available = roundMoney(num(fresh.fiatBalance) - num(fresh.reservedFiat));
  if (available < amount) {
    throw new Error(
      `The cooperative treasury is short ${roundMoney(amount - available).toFixed(
        2,
      )} ${currency}: a payout that is announced and not funded is worse than no payout`,
    );
  }
}

export interface PayoutPreviewRow {
  memberId: string;
  userId: string;
  username: string;
  shares: number;
  sharePercent: number | null;
  amount: number;
}

export interface PayoutPreview {
  coopId: string;
  currency: string;
  amount: number;
  totalShares: number;
  allocated: number;
  treasuryAvailable: number;
  /** Сколько не хватает в кассе; 0 — хватает. */
  shortfall: number;
  rows: PayoutPreviewRow[];
}

/** §21 — расклад, каким председатель видит его до нажатия. */
export async function previewPayout(
  input: { coopId: string; userId: string; amount: number },
  db: Db = prisma,
): Promise<PayoutPreview> {
  const chair = await assertCoopChair(input.coopId, input.userId, db);
  const amount = roundMoney(Math.max(0, input.amount));

  const members = await db.coopMember.findMany({
    where: { coopId: input.coopId, status: "ACTIVE" },
    orderBy: { joinedAt: "asc" },
    include: { user: { select: { id: true, username: true } } },
  });
  const totalShares = members.reduce((sum, m) => sum + Math.max(0, m.shares), 0);
  const allocations = distributeIncome(
    amount,
    members.map((m) => ({ memberId: m.id, shares: m.shares })),
  );

  const treasury = await coopTreasuryWallet(input.coopId, db);
  const available = roundMoney(num(treasury.fiatBalance) - num(treasury.reservedFiat));

  return {
    coopId: input.coopId,
    currency: chair.currency,
    amount,
    totalShares,
    allocated: roundMoney(allocations.reduce((sum, a) => sum + a.amount, 0)),
    treasuryAvailable: available,
    shortfall: Math.max(0, roundMoney(amount - available)),
    rows: members.map((m, index) => ({
      memberId: m.id,
      userId: m.user.id,
      username: m.user.username,
      shares: m.shares,
      sharePercent: sharePercent(m.shares, totalShares),
      amount: allocations[index].amount,
    })),
  };
}

export interface PayoutAllocationView {
  id: string;
  memberId: string;
  username: string;
  shares: number;
  amount: number;
  paidAt: Date | null;
  rail: PayoutRail | null;
  reference: string | null;
  settlementRef: string | null;
  failureReason: string | null;
}

export interface PayoutView {
  id: string;
  coopId: string;
  periodStart: Date;
  periodEnd: Date;
  incomeAmount: number;
  currency: string;
  totalShares: number;
  rail: PayoutRail;
  status: PayoutStatus;
  settledAt: Date | null;
  settlementRef: string | null;
  note: string | null;
  createdAt: Date;
  memberCount: number;
  paidCount: number;
  paidAmount: number;
  allocations: PayoutAllocationView[];
}

type PayoutRow = Prisma.CoopPayoutGetPayload<{
  include: { allocations: { include: { member: { include: { user: true } } } } };
}>;

function toView(row: PayoutRow): PayoutView {
  const allocations: PayoutAllocationView[] = row.allocations.map((a) => ({
    id: a.id,
    memberId: a.memberId,
    username: a.member.user.username,
    shares: a.shares,
    amount: num(a.amount),
    paidAt: a.paidAt,
    rail: a.rail as PayoutRail | null,
    reference: a.reference,
    settlementRef: a.settlementRef,
    failureReason: a.failureReason,
  }));
  return {
    id: row.id,
    coopId: row.coopId,
    periodStart: row.periodStart,
    periodEnd: row.periodEnd,
    incomeAmount: num(row.incomeAmount),
    currency: row.currency,
    totalShares: row.totalShares,
    rail: row.rail as PayoutRail,
    status: row.status as PayoutStatus,
    settledAt: row.settledAt,
    settlementRef: row.settlementRef,
    note: row.note,
    createdAt: row.createdAt,
    memberCount: allocations.length,
    paidCount: allocations.filter((a) => a.paidAt !== null).length,
    paidAmount: roundMoney(
      allocations.filter((a) => a.paidAt !== null).reduce((sum, a) => sum + a.amount, 0),
    ),
    allocations,
  };
}

const PAYOUT_INCLUDE = {
  allocations: {
    include: { member: { include: { user: true } } },
    orderBy: { amount: "desc" as const },
  },
} as const;

async function loadPayout(payoutId: string, db: Db = prisma): Promise<PayoutView> {
  const row = await db.coopPayout.findUniqueOrThrow({
    where: { id: payoutId },
    include: PAYOUT_INCLUDE,
  });
  return toView(row as PayoutRow);
}

export interface CreatePayoutInput {
  coopId: string;
  userId: string;
  periodStart: Date;
  periodEnd: Date;
  amount: number;
  note?: string | null;
  rail?: PayoutRail;
  /** false — только посчитать расклад; деньги уйдут позже `settlePayout`. */
  settle?: boolean;
  idempotencyKey?: string | null;
}

/**
 * §21 — закрыть период: посчитать расклад и исполнить его.
 *
 * Одна транзакция на всё. Касса берётся под `FOR UPDATE` до любой проверки:
 * иначе два одновременных наряда оба увидят один и тот же остаток и вместе
 * выплатят больше, чем в кассе есть. Расклад создаётся до исполнения, потому
 * что ключ идемпотентности и уникальность периода — это колонки, и пусть они
 * отобьют повтор раньше, чем начнут двигаться деньги.
 */
export async function createPayout(input: CreatePayoutInput): Promise<PayoutView> {
  const chair = await assertCoopChair(input.coopId, input.userId);
  const rail: PayoutRail = input.rail ?? "INTERNAL";
  // Гейт спрашивается до транзакции: расклад под исполнителя, которого не
  // существует, — это обещание, а не выплата.
  if (rail === "CONTRACT") assertCoopPayoutContractOpen();

  const amount = roundMoney(input.amount);
  if (!(amount > 0)) throw new RangeError(`Payout must be positive, got ${input.amount}`);
  if (input.periodStart.getTime() >= input.periodEnd.getTime()) {
    throw new RangeError("The period must start before it ends");
  }

  const key = input.idempotencyKey?.trim() || null;
  if (key) {
    const existing = await prisma.coopPayout.findUnique({ where: { idempotencyKey: key } });
    if (existing) return loadPayout(existing.id);
  }

  try {
    const payoutId = await prisma.$transaction(async (tx) => {
      const treasury = await coopTreasuryWallet(input.coopId, tx);
      await tx.$queryRaw`SELECT id FROM "Wallet" WHERE id = ${treasury.id} FOR UPDATE`;

      const duplicate = await tx.coopPayout.findUnique({
        where: {
          coopId_periodStart_periodEnd: {
            coopId: input.coopId,
            periodStart: input.periodStart,
            periodEnd: input.periodEnd,
          },
        },
      });
      if (duplicate) {
        throw new Error(
          `Cooperative ${input.coopId} already has a payout for ${input.periodStart
            .toISOString()
            .slice(0, 10)}..${input.periodEnd.toISOString().slice(0, 10)}`,
        );
      }

      await assertTreasuryCovers(tx, treasury.id, amount, chair.currency);

      const members = await tx.coopMember.findMany({
        where: { coopId: input.coopId, status: "ACTIVE" },
        orderBy: { joinedAt: "asc" },
      });
      if (members.length === 0) throw new Error("The cooperative has no active members");

      const allocations = distributeIncome(
        amount,
        members.map((m) => ({ memberId: m.id, shares: m.shares })),
      );
      const totalShares = members.reduce((sum, m) => sum + Math.max(0, m.shares), 0);

      const created = await tx.coopPayout.create({
        data: {
          coopId: input.coopId,
          periodStart: input.periodStart,
          periodEnd: input.periodEnd,
          incomeAmount: new Prisma.Decimal(amount),
          currency: chair.currency,
          totalShares,
          note: input.note ?? undefined,
          rail,
          status: "CALCULATED",
          idempotencyKey: key,
        },
      });

      // Ссылка наряда известна до исполнения и больше не меняется: по ней
      // контракт отказывает повтору, и по ней же приходит подтверждение.
      for (const a of allocations) {
        await tx.coopPayoutAllocation.create({
          data: {
            payoutId: created.id,
            memberId: a.memberId,
            shares: a.shares,
            amount: new Prisma.Decimal(a.amount),
            reference: payoutReference(created.id, a.memberId),
          },
        });
      }

      await writeAudit(tx, {
        actor: input.userId,
        entity: "CoopPayout",
        entityId: created.id,
        action: "coop.payout.record",
        after: {
          incomeAmount: amount,
          totalShares,
          rail,
          allocations: allocations.map((a) => ({ memberId: a.memberId, amount: a.amount })),
        },
      });

      if (input.settle !== false) {
        await settleInside(tx, created.id, input.userId, treasury.id);
      }
      return created.id;
    });

    return loadPayout(payoutId);
  } catch (err) {
    // Проиграл гонку за ключ идемпотентности: ответ победителя, а не ошибка
    // базы (§15 «повтор отдаёт сохранённый ответ»).
    if (key && err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      const target = String(err.meta?.target ?? "");
      if (target.includes("idempotencyKey")) {
        for (let attempt = 0; attempt < 10; attempt += 1) {
          const existing = await prisma.coopPayout.findUnique({ where: { idempotencyKey: key } });
          if (existing) return loadPayout(existing.id);
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        throw new PayoutInFlightError("The same payout is already being processed");
      }
    }
    throw err;
  }
}

/**
 * Исполнение внутри уже открытой транзакции с уже заблокированной кассой.
 *
 * Берутся только неоплаченные строки, поэтому повтор доплачивает остаток и
 * никогда не платит дважды. Состояние пишется из `payoutStatusFrom`, то есть
 * выводится из строк — другого источника правды о том, дошли ли деньги, нет.
 */
async function settleInside(
  tx: Db,
  payoutId: string,
  actorUserId: string,
  treasuryWalletId: string,
): Promise<void> {
  const payout = await tx.coopPayout.findUniqueOrThrow({
    where: { id: payoutId },
    include: { allocations: { include: { member: { select: { userId: true } } } } },
  });

  const pending = payout.allocations.filter((a) => a.paidAt === null && num(a.amount) > 0);
  const items: PayoutInstruction[] = pending.map((a) => ({
    allocationId: a.id,
    memberId: a.memberId,
    userId: a.member.userId,
    amount: num(a.amount),
    currency: payout.currency,
    reference: a.reference ?? payoutReference(payout.id, a.memberId),
  }));

  const rail = payout.rail as PayoutRail;
  // Расчёт мог пройти вчера, а деньги кассы — уйти сегодня на заявки биржи.
  // Поэтому доплата спрашивает кассу заново, а не верит проверке расчёта.
  if (rail === "INTERNAL" && items.length > 0) {
    await assertTreasuryCovers(
      tx,
      treasuryWalletId,
      roundMoney(items.reduce((sum, i) => sum + i.amount, 0)),
      payout.currency,
    );
  }

  const settlements = items.length
    ? await executorFor(rail).settle(
        tx,
        {
          payoutId: payout.id,
          coopId: payout.coopId,
          zoneId: (await tx.cooperative.findUniqueOrThrow({ where: { id: payout.coopId } })).zoneId,
          treasuryWalletId,
          actorUserId,
        },
        items,
      )
    : [];

  const now = new Date();
  for (const settlement of settlements) {
    await tx.coopPayoutAllocation.update({
      where: { id: settlement.allocationId },
      data: {
        paidAt: settlement.settled ? now : null,
        rail,
        settlementRef: settlement.settlementRef,
        failureReason: settlement.failureReason,
      },
    });
  }

  const after = await tx.coopPayoutAllocation.findMany({ where: { payoutId: payout.id } });
  let status = payoutStatusFrom(after.map((a) => ({ amount: num(a.amount), paidAt: a.paidAt })));
  // Контракт получил наряд, но подтверждения ещё нет: «отправлено, ждём» —
  // состояние, которого не было бы, если склеить расклад с исполнением.
  if (rail === "CONTRACT" && status === "CALCULATED" && items.length > 0) status = "SETTLING";

  await tx.coopPayout.update({
    where: { id: payout.id },
    data: {
      status,
      settledAt: status === "SETTLED" ? now : null,
    },
  });

  await writeAudit(tx, {
    actor: actorUserId,
    entity: "CoopPayout",
    entityId: payout.id,
    action: "coop.payout.settle",
    after: {
      rail,
      status,
      settled: settlements.filter((s) => s.settled).length,
      amount: roundMoney(items.reduce((sum, i) => sum + i.amount, 0)),
    },
  });
}

/** §21 — доисполнить посчитанный расклад (или остаток после сбоя). */
export async function settlePayout(input: {
  coopId: string;
  userId: string;
  payoutId: string;
}): Promise<PayoutView> {
  await assertCoopChair(input.coopId, input.userId);
  const payout = await prisma.coopPayout.findUnique({
    where: { id: input.payoutId },
    select: { coopId: true, rail: true },
  });
  if (!payout || payout.coopId !== input.coopId) throw new Error("Payout not found");
  if ((payout.rail as PayoutRail) === "CONTRACT") assertCoopPayoutContractOpen();

  await prisma.$transaction(async (tx) => {
    const treasury = await coopTreasuryWallet(input.coopId, tx);
    await tx.$queryRaw`SELECT id FROM "Wallet" WHERE id = ${treasury.id} FOR UPDATE`;
    await settleInside(tx, input.payoutId, input.userId, treasury.id);
  });

  return loadPayout(input.payoutId);
}

export interface PayoutListRow extends Omit<PayoutView, "allocations"> {
  allocations?: never;
}

/** §21 — список выплат, каким его видит председатель. */
export async function readCoopPayouts(
  coopId: string,
  userId: string,
  db: Db = prisma,
): Promise<PayoutListRow[]> {
  await assertCoopChair(coopId, userId, db);
  const rows = await db.coopPayout.findMany({
    where: { coopId },
    orderBy: { periodStart: "desc" },
    take: 60,
    include: PAYOUT_INCLUDE,
  });
  return rows.map((row) => {
    const { allocations: _allocations, ...rest } = toView(row as PayoutRow);
    return rest;
  });
}

/** §21 — одна выплата со строками расклада. */
export async function readCoopPayout(
  coopId: string,
  userId: string,
  payoutId: string,
  db: Db = prisma,
): Promise<PayoutView> {
  await assertCoopChair(coopId, userId, db);
  const row = await db.coopPayout.findUnique({ where: { id: payoutId }, include: PAYOUT_INCLUDE });
  if (!row || row.coopId !== coopId) throw new Error("Payout not found");
  return toView(row as PayoutRow);
}
