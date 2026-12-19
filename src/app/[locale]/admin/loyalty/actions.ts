"use server";

// Админка программы лояльности (решение владельца 2026-12-19): уровни
// обслуживания клиента и присвоение уровня человеку.
//
// Строка `AdminAuditLog` пишется в той же транзакции, что и изменение, —
// ред. 7 §2; сторож `admin-guard.test.ts` требует её в каждой экспортируемой
// функции этого файла.

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { adminFromAction, recordAdminAction } from "@/lib/audit/admin-log";
import { assignTier, saveTier } from "@/lib/loyalty/tier-service";
import { errorForLog, publicErrorMessage } from "@/lib/public-error";

export type ActionResult = { ok: true } | { ok: false; formError: string };

async function asOperator<T>(run: (userId: string) => Promise<T>): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { ok: false, formError: "Not authenticated." };
  if (session.user.role !== "ADMIN") return { ok: false, formError: "Operators only." };
  try {
    await run(session.user.id);
    revalidatePath("/[locale]/admin/loyalty", "page");
    return { ok: true };
  } catch (err) {
    console.error("[loyalty] не сохранилось", errorForLog(err));
    return { ok: false, formError: publicErrorMessage(err, "Could not save.") };
  }
}

const tierSchema = z.object({
  id: z.string().min(1).nullable(),
  name: z.string().trim().min(2).max(80),
  rank: z.number().int().min(0).max(1000),
  clientSharePct: z.number().min(0).max(100),
  isDefault: z.boolean(),
  active: z.boolean(),
  note: z.string().trim().max(200).nullable(),
});

export async function saveTierAction(input: unknown): Promise<ActionResult> {
  const parsed = tierSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, formError: parsed.error.issues[0]?.message ?? "Invalid input." };
  }
  const value = parsed.data;

  return asOperator(async (userId) => {
    const actor = await adminFromAction(userId);
    await saveTier(
      {
        id: value.id ?? undefined,
        name: value.name,
        rank: value.rank,
        clientSharePct: value.clientSharePct,
        isDefault: value.isDefault,
        active: value.active,
        note: value.note,
        actorId: userId,
      },
      prisma,
      (tx, tier, before) =>
        recordAdminAction(
          {
            actor,
            action: "loyalty.tier.saved",
            targetType: "LoyaltyTier",
            targetId: tier.id,
            before,
            after: value,
          },
          tx,
        ),
    );
  });
}

const assignSchema = z.object({
  username: z.string().trim().min(1).max(80),
  tierId: z.string().min(1),
  reason: z.string().trim().max(200).nullable(),
});

export async function assignTierAction(input: unknown): Promise<ActionResult> {
  const parsed = assignSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, formError: parsed.error.issues[0]?.message ?? "Invalid input." };
  }
  const value = parsed.data;

  return asOperator(async (userId) => {
    // Человек называется ником, а не идентификатором: оператор знает ник, а
    // идентификатор ему взять негде.
    const user = await prisma.user.findUnique({
      where: { username: value.username.toLowerCase() },
      select: { id: true },
    });
    if (!user) throw new Error("Такого ника нет");

    const actor = await adminFromAction(userId);
    await assignTier(
      { userId: user.id, tierId: value.tierId, actorId: userId, reason: value.reason },
      prisma,
      (tx, membership, before) =>
        recordAdminAction(
          {
            actor,
            action: "loyalty.tier.assigned",
            targetType: "LoyaltyMembership",
            targetId: membership.id,
            before,
            after: { tierId: value.tierId, reason: value.reason },
          },
          tx,
        ),
    );
  });
}
