"use server";

// Страница наценки — решение владельца 2026-12-19: ставку правят экономисты, а
// не программист. Права ADMIN; отдельной роли «экономист» у нас нет, и это
// вопрос владельцу, а не повод отложить таблицу.
//
// Строка `AdminAuditLog` пишется в той же транзакции, что и изменение
// (ред. 7 §2); сторож `admin-guard.test.ts` требует её в каждой
// экспортируемой функции этого файла.

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { adminFromAction, recordAdminAction } from "@/lib/audit/admin-log";
import { publishRule, retireRule, STATION_KINDS } from "@/lib/emsp/markup-service";
import { errorForLog, publicErrorMessage } from "@/lib/public-error";

export type ActionResult = { ok: true } | { ok: false; formError: string };

async function asOperator<T>(run: (userId: string) => Promise<T>): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { ok: false, formError: "Not authenticated." };
  if (session.user.role !== "ADMIN") return { ok: false, formError: "Operators only." };
  try {
    await run(session.user.id);
    revalidatePath("/[locale]/admin/markup", "page");
    return { ok: true };
  } catch (err) {
    console.error("[markup] не сохранилось", errorForLog(err));
    return { ok: false, formError: publicErrorMessage(err, "Could not save.") };
  }
}

const ruleSchema = z.object({
  name: z.string().trim().min(2).max(80),
  countryCode: z
    .string()
    .trim()
    .regex(/^[A-Za-z]{2}$/)
    .nullable(),
  zoneCode: z.string().trim().min(1).max(40).nullable(),
  operatorKey: z.string().trim().min(1).max(40).nullable(),
  stationKind: z.enum(STATION_KINDS).nullable(),
  cpoPriceFrom: z.number().min(0).max(100).nullable(),
  cpoPriceTo: z.number().min(0).max(100).nullable(),
  percent: z.number().min(0).max(100),
  perKwh: z.number().min(0).max(100),
  perSession: z.number().min(0).max(10_000),
  priority: z.number().int().min(0).max(1000),
  note: z.string().trim().max(200).nullable(),
});

export async function publishMarkupRuleAction(input: unknown): Promise<ActionResult> {
  const parsed = ruleSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, formError: parsed.error.issues[0]?.message ?? "Invalid input." };
  }
  const value = parsed.data;

  return asOperator(async (userId) => {
    const actor = await adminFromAction(userId);
    await publishRule(
      {
        ...value,
        countryCode: value.countryCode ? value.countryCode.toUpperCase() : null,
        authoredBy: `user:${userId}`,
      },
      prisma,
      (tx, rule) =>
        recordAdminAction(
          {
            actor,
            action: "markup.rule.published",
            targetType: "MarkupRule",
            targetId: rule.id,
            after: value,
          },
          tx,
        ),
    );
  });
}

const retireSchema = z.object({ id: z.string().min(1) });

export async function retireMarkupRuleAction(input: unknown): Promise<ActionResult> {
  const parsed = retireSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, formError: parsed.error.issues[0]?.message ?? "Invalid input." };
  }

  return asOperator(async (userId) => {
    const actor = await adminFromAction(userId);
    await retireRule(parsed.data.id, `user:${userId}`, prisma, (tx, rule) =>
      recordAdminAction(
        {
          actor,
          action: "markup.rule.retired",
          targetType: "MarkupRule",
          targetId: rule.id,
        },
        tx,
      ),
    );
  });
}
