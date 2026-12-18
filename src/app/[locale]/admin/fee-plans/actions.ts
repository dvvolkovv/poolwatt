"use server";

// §53 — the operator's own table: plans, rates, subscriptions, and the
// individual terms for a particular partner.

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { auth } from "@/lib/auth";
import { assignPartnerPlan, savePlan } from "@/lib/pricing/fee-plan-service";
import { adminFromAction, recordAdminAction } from "@/lib/audit/admin-log";
import { prisma } from "@/lib/prisma";
import { errorForLog, publicErrorMessage } from "@/lib/public-error";

export type ActionResult = { ok: true } | { ok: false; formError: string };

const pct = z.number().min(0).max(100);

const planSchema = z.object({
  name: z.string().trim().min(2).max(80),
  tier: z.enum(["BASIC", "EXTENDED", "CORPORATE"]),
  participantType: z.enum(["PRODUCER", "WHOLESALE", "COOPERATIVE", "OPERATOR"]).nullable(),
  tradeFeePct: pct,
  chargeFeePct: pct,
  bookingFeePct: pct,
  subscriptionFiat: z.number().min(0).max(1_000_000),
  subscriptionPeriod: z.enum(["month", "quarter", "year"]),
  currency: z.string().length(3),
  includedInvoices: z.number().int().min(0).max(1_000_000).nullable(),
  includedCampaigns: z.number().int().min(0).max(10_000).nullable(),
  isDefault: z.boolean(),
  active: z.boolean(),
});

// `run` получает id администратора: строку журнала пишет само действие,
// чтобы сторож `admin-guard.test.ts` видел её в каждой экспортируемой функции.
async function asOperator<T>(run: (userId: string) => Promise<T>): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user) return { ok: false, formError: "Not authenticated." };
  if (session.user.role !== "ADMIN") return { ok: false, formError: "Operators only." };
  try {
    await run(session.user.id);
    revalidatePath("/[locale]/admin/fee-plans", "page");
    return { ok: true };
  } catch (err) {
    // Текст ошибки базы в форму не идёт — только доменные сообщения (ревью 7b, Б10).
    console.error("[fee-plans] не сохранилось", errorForLog(err));
    return { ok: false, formError: publicErrorMessage(err, "Could not save.") };
  }
}

export async function savePlanAction(input: unknown): Promise<ActionResult> {
  const parsed = planSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, formError: parsed.error.issues[0]?.message ?? "Invalid input." };
  }
  return asOperator(async (userId) => {
    // План сохраняется по имени: «до» — строка с тем же именем, если была.
    const before = await prisma.platformFeePlan.findUnique({
      where: { name: parsed.data.name.trim() },
    });
    const actor = await adminFromAction(userId);
    await savePlan(parsed.data, (tx, plan) =>
      recordAdminAction(
        {
          actor,
          action: "fee-plan.saved",
          targetType: "PlatformFeePlan",
          targetId: plan.id,
          before,
          after: plan,
        },
        tx,
      ),
    );
  });
}

const assignSchema = z
  .object({
    planId: z.string().min(1),
    companyId: z.string().min(1).nullable(),
    operatorId: z.string().min(1).nullable(),
    overrideTradeFeePct: pct.nullable(),
    overrideChargeFeePct: pct.nullable(),
    overrideBookingFeePct: pct.nullable(),
    note: z.string().trim().max(200).nullable(),
  })
  .refine((v) => Boolean(v.companyId) !== Boolean(v.operatorId), {
    message: "Name either a company or a network, not both.",
  });

export async function assignPlanAction(input: unknown): Promise<ActionResult> {
  const parsed = assignSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, formError: parsed.error.issues[0]?.message ?? "Invalid input." };
  }
  const v = parsed.data;

  // Only the fields the operator actually filled in become overrides: §53's
  // individual terms are a patch over a plan, not a copy of it.
  const overrides: Record<string, number> = {};
  if (v.overrideTradeFeePct != null) overrides.tradeFeePct = v.overrideTradeFeePct;
  if (v.overrideChargeFeePct != null) overrides.chargeFeePct = v.overrideChargeFeePct;
  if (v.overrideBookingFeePct != null) overrides.bookingFeePct = v.overrideBookingFeePct;

  // Кого ставят на план — проверка до действия, а не `!` в запросе «до»
  // (ревью 7b, Б15): без обоих полей запрос упал бы ошибкой базы.
  const companyId = v.companyId ?? null;
  const operatorId = v.operatorId ?? null;
  if (!companyId && !operatorId) {
    return { ok: false, formError: "Name the company or the network being put on a plan" };
  }

  return asOperator(async (userId) => {
    const before = companyId
      ? await prisma.partnerPlan.findUnique({ where: { companyId } })
      : await prisma.partnerPlan.findUnique({ where: { operatorId: operatorId as string } });
    const actor = await adminFromAction(userId);
    await assignPartnerPlan(
      {
        planId: v.planId,
        companyId: v.companyId ?? undefined,
        operatorId: v.operatorId ?? undefined,
        overrides,
        note: v.note,
      },
      (tx, assigned) =>
        recordAdminAction(
          {
            actor,
            action: "fee-plan.assigned",
            targetType: "PartnerPlan",
            targetId: assigned.id,
            before,
            after: assigned,
            // Ставки поверх плана — JSON в строке, в белый список он не входит.
            details: overrides,
          },
          tx,
        ),
    );
  });
}
