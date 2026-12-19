/**
 * Уровни обслуживания клиента — сторона программы лояльности в решении
 * владельца 2026-12-19: «внутри в админке программы лояльности эти тарифы
 * выстраиваются для клиентов по уровню их обслуживания».
 *
 * Доля уровня — это то, сколько из полученного от продавца кэшбэка уходит
 * клиенту; остаток остаётся программе за маркетинговые услуги. Остаток не
 * хранится: два числа, обязанные складываться в сто, однажды разойдутся.
 *
 * «Уровня нет» — это `null`, а не нулевая доля. Клиент, которому программа
 * ещё не назначила уровень и у которой нет уровня по умолчанию, ничего не
 * получает не потому, что ему обещали ноль, а потому, что считать нечем, — и
 * расчёт обязан сказать именно это.
 */

import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { writeAudit } from "@/lib/exchange/audit";
import { num } from "@/lib/exchange/decimal";

type Db = typeof prisma;

/** Уровень не принят: причина пишется администратору словами. */
export class TierRejectedError extends Error {}

export type TierView = {
  id: string;
  name: string;
  rank: number;
  clientSharePct: number;
  isDefault: boolean;
  active: boolean;
  note: string | null;
  /** Сколько человек на этом уровне. */
  members: number;
};

export async function readTiers(db: Db = prisma): Promise<TierView[]> {
  const rows = await db.loyaltyTier.findMany({
    orderBy: [{ rank: "asc" }, { name: "asc" }],
    include: { _count: { select: { memberships: true } } },
  });
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    rank: row.rank,
    clientSharePct: num(row.clientSharePct),
    isDefault: row.isDefault,
    active: row.active,
    note: row.note,
    members: row._count.memberships,
  }));
}

/**
 * Завести или поправить уровень. Признак «по умолчанию» снимается со всех
 * остальных в той же транзакции: двух «по умолчанию» не бывает, и выбирать
 * между ними монеткой программа не должна. В базе это же держит частичный
 * уникальный индекс.
 */
export async function saveTier(
  input: {
    id?: string;
    name: string;
    rank?: number;
    clientSharePct: number;
    isDefault?: boolean;
    active?: boolean;
    note?: string | null;
    actorId: string;
  },
  db: Db = prisma,
  /**
   * Строка журнала администраторов (ред. 7 §2) — в той же транзакции, что и
   * изменение: действие админки без следа в журнале ничем не отличается от
   * чужих рук.
   */
  record?: (tx: Prisma.TransactionClient, tier: { id: string }, before: unknown) => Promise<void>,
) {
  const name = input.name.trim();
  if (!name) throw new TierRejectedError("У уровня обслуживания нет имени");
  if (
    !Number.isFinite(input.clientSharePct) ||
    input.clientSharePct < 0 ||
    input.clientSharePct > 100
  ) {
    throw new TierRejectedError(`Доля клиента бывает от 0 до 100 %: ${input.clientSharePct}`);
  }

  return db.$transaction(async (tx) => {
    const fields = {
      name,
      rank: input.rank ?? 0,
      clientSharePct: input.clientSharePct,
      isDefault: input.isDefault ?? false,
      active: input.active ?? true,
      note: input.note ?? null,
    };

    if (fields.isDefault) {
      await tx.loyaltyTier.updateMany({
        where: { isDefault: true, ...(input.id ? { id: { not: input.id } } : {}) },
        data: { isDefault: false },
      });
    }

    const before = input.id
      ? await tx.loyaltyTier.findUnique({ where: { id: input.id } })
      : null;
    if (input.id && !before) throw new TierRejectedError("Такого уровня обслуживания нет");

    const row = input.id
      ? await tx.loyaltyTier.update({ where: { id: input.id }, data: fields })
      : await tx.loyaltyTier.create({ data: fields });

    await writeAudit(tx, {
      actor: `user:${input.actorId}`,
      entity: "LoyaltyTier",
      entityId: row.id,
      action: before ? "loyalty.tier.changed" : "loyalty.tier.created",
      before: before
        ? { name: before.name, clientSharePct: num(before.clientSharePct), isDefault: before.isDefault }
        : undefined,
      after: { name: row.name, clientSharePct: num(row.clientSharePct), isDefault: row.isDefault },
    });

    if (record) await record(tx, row, before);
    return row;
  });
}

/** Присвоить человеку уровень. Один человек — один уровень. */
export async function assignTier(
  input: { userId: string; tierId: string; actorId: string; reason?: string | null },
  db: Db = prisma,
  record?: (
    tx: Prisma.TransactionClient,
    membership: { id: string },
    before: unknown,
  ) => Promise<void>,
) {
  return db.$transaction(async (tx) => {
    const tier = await tx.loyaltyTier.findUnique({ where: { id: input.tierId } });
    if (!tier) throw new TierRejectedError("Такого уровня обслуживания нет");

    const before = await tx.loyaltyMembership.findUnique({ where: { userId: input.userId } });

    const row = await tx.loyaltyMembership.upsert({
      where: { userId: input.userId },
      create: {
        userId: input.userId,
        tierId: input.tierId,
        assignedById: input.actorId,
        reason: input.reason ?? null,
      },
      update: {
        tierId: input.tierId,
        assignedById: input.actorId,
        reason: input.reason ?? null,
        activeFrom: new Date(),
      },
    });

    await writeAudit(tx, {
      actor: `user:${input.actorId}`,
      entity: "LoyaltyMembership",
      entityId: row.id,
      action: "loyalty.tier.assigned",
      before: before ? { tierId: before.tierId } : undefined,
      after: { tierId: row.tierId, reason: row.reason },
    });

    if (record) await record(tx, row, before);
    return row;
  });
}

export type ClientTier = { id: string; name: string; clientSharePct: number; assigned: boolean };

/**
 * Уровень, по которому считается доля клиента: присвоенный, а если его нет —
 * уровень по умолчанию. Выключенный уровень по умолчанию не навязывается:
 * выключили его как раз затем, чтобы по нему не считали.
 */
export async function readClientTier(userId: string, db: Db = prisma): Promise<ClientTier | null> {
  const membership = await db.loyaltyMembership.findUnique({
    where: { userId },
    include: { tier: true },
  });
  if (membership && membership.tier.active) {
    return {
      id: membership.tier.id,
      name: membership.tier.name,
      clientSharePct: num(membership.tier.clientSharePct),
      assigned: true,
    };
  }

  const fallback = await db.loyaltyTier.findFirst({ where: { isDefault: true, active: true } });
  if (!fallback) return null;
  return {
    id: fallback.id,
    name: fallback.name,
    clientSharePct: num(fallback.clientSharePct),
    assigned: false,
  };
}
