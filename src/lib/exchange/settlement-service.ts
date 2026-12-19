// Денежный журнал участника — ТЗ §19 (US-13) и §21: остаток и выписка.
//
// Решение владельца 2026-12-19: банковского контура у проекта нет. Счёт здесь —
// внутренняя бухгалтерия платформы, а не счёт в банке: у него нет ни номера,
// ни банка, и открыть его можно без всякого провайдера. Деньги на него и с
// него ходят единственной дверью — криптоэквайрингом Trientes
// (`docs/superpowers/specs/2026-12-19-crypto-only-settlement-design.md`).

import { Prisma, SettlementAccountStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { type Db, writeAudit } from "./audit";
import { num } from "./decimal";
import { FeatureClosedError } from "./gates";
import { hasVerifiedKyc } from "./membership";
import { roundMoney } from "./precision";

/** US-13 — open the account for an approved company. Idempotent. */
export async function openCompanyAccount(db: Db, companyId: string, currency = "EUR") {
  const existing = await db.settlementAccount.findUnique({ where: { companyId } });
  if (existing) return existing;

  const account = await db.settlementAccount.create({
    data: { companyId, currency },
  });
  await writeAudit(db, {
    actor: "system",
    entity: "SettlementAccount",
    entityId: account.id,
    action: "account.opened",
    after: { companyId, currency },
  });
  return account;
}

/** §21 — open the personal account of a KYC'd user. Idempotent. */
export async function openUserAccount(db: Db, userId: string, currency = "EUR") {
  if (!(await hasVerifiedKyc(db, userId))) {
    throw new FeatureClosedError("A personal account needs verified KYC (ТЗ §21)");
  }
  const existing = await db.settlementAccount.findUnique({ where: { userId } });
  if (existing) return existing;

  const account = await db.settlementAccount.create({
    data: { userId, currency },
  });
  await writeAudit(db, {
    actor: "system",
    entity: "SettlementAccount",
    entityId: account.id,
    action: "account.opened",
    after: { userId, currency },
  });
  return account;
}

/** Book a statement line and move the account balance (§19 statement). */
export async function bookEntry(
  db: Db,
  args: { accountId: string; amount: number; description: string; reference?: string | null },
) {
  const amount = roundMoney(args.amount);
  if (amount === 0) throw new RangeError("Cannot book a zero-amount entry");

  const account = await db.settlementAccount.findUniqueOrThrow({
    where: { id: args.accountId },
  });
  if (account.status !== SettlementAccountStatus.ACTIVE) {
    throw new Error(`Account ${account.id} is ${account.status}`);
  }

  const entry = await db.settlementEntry.create({
    data: {
      accountId: args.accountId,
      amount: new Prisma.Decimal(amount),
      currency: account.currency,
      description: args.description,
      reference: args.reference ?? null,
    },
  });
  await db.settlementAccount.update({
    where: { id: args.accountId },
    data: { balance: { increment: new Prisma.Decimal(amount) } },
  });
  return entry;
}

export interface StatementLine {
  id: string;
  amount: number;
  currency: string;
  description: string;
  reference: string | null;
  bookedAt: string;
}

/** GET /v1/accounts/{id}/statement. */
export async function readStatement(
  accountId: string,
  opts: { from?: Date; to?: Date; limit?: number } = {},
  db: Db = prisma,
): Promise<{ currency: string; balance: number; lines: StatementLine[] }> {
  const account = await db.settlementAccount.findUniqueOrThrow({
    where: { id: accountId },
    include: {
      entries: {
        where: {
          ...(opts.from || opts.to
            ? { bookedAt: { ...(opts.from ? { gte: opts.from } : {}), ...(opts.to ? { lte: opts.to } : {}) } }
            : {}),
        },
        orderBy: { bookedAt: "desc" },
        take: Math.min(opts.limit ?? 100, 500),
      },
    },
  });

  return {
    currency: account.currency,
    balance: num(account.balance),
    lines: account.entries.map((e) => ({
      id: e.id,
      amount: num(e.amount),
      currency: e.currency,
      description: e.description,
      reference: e.reference,
      bookedAt: e.bookedAt.toISOString(),
    })),
  };
}
