// GET, POST /v1/admin/fee-plans — ТЗ §53, O-7.
//
// Тарифные планы платформы: ставки сделки, зарядки и брони, подписка и
// включённое в неё. Правка одного плана живёт рядом
// (`PUT /v1/admin/fee-plans/{id}`) и остаётся там.
//
// Карточных тарифов §53 здесь нет: интерчейндж назначает не Poolwatt, и
// переключатель закрыт — метод отвечает 503, а не выдумывает цену.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, forbidden, ok, operatorUser, parseBody } from "@/lib/exchange/api";
import { FeeePlanError, readPartnerPlans, readPlans, savePlan } from "@/lib/pricing/fee-plan-service";
import { FeatureClosedError } from "@/lib/exchange/gates";
import { adminFromRequest, recordAdminAction } from "@/lib/audit/admin-log";
import { prisma } from "@/lib/prisma";

const pct = z.number().min(0).max(100);

const bodySchema = z.object({
  name: z.string().trim().min(2).max(80),
  tier: z.enum(["BASIC", "EXTENDED", "CORPORATE"]),
  participantType: z
    .enum(["PRODUCER", "WHOLESALE", "COOPERATIVE", "OPERATOR"])
    .nullable()
    .default(null),
  tradeFeePct: pct,
  chargeFeePct: pct,
  bookingFeePct: pct,
  subscriptionFiat: z.number().min(0).max(1_000_000),
  subscriptionPeriod: z.enum(["month", "quarter", "year"]),
  currency: z.string().length(3),
  includedInvoices: z.number().int().min(0).max(1_000_000).nullable().default(null),
  includedCampaigns: z.number().int().min(0).max(10_000).nullable().default(null),
  isDefault: z.boolean().default(false),
  active: z.boolean().default(true),
});

export async function GET() {
  const operator = await operatorUser();
  if (!operator) return forbidden("Operator role required");

  const [plans, partners] = await Promise.all([readPlans(), readPartnerPlans()]);
  return ok({ plans, partners });
}

export async function POST(req: NextRequest) {
  const operator = await operatorUser();
  if (!operator) return forbidden("Operator role required");

  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  try {
    const before = await prisma.platformFeePlan.findUnique({
      where: { name: parsed.data.name.trim() },
    });
    // Строка журнала идёт в транзакции самой правки: ред. 7 §2, «атомарность».
    const actor = adminFromRequest(operator.id, req);
    const plan = await savePlan(parsed.data, (tx, saved) =>
      recordAdminAction(
        {
          actor,
          action: "fee-plan.saved",
          targetType: "PlatformFeePlan",
          targetId: saved.id,
          before,
          after: saved,
        },
        tx,
      ),
    );
    return ok({ plan: { id: plan.id, name: plan.name, tier: plan.tier } }, 201);
  } catch (err) {
    if (err instanceof FeatureClosedError) return fail(err.message, 503);
    if (err instanceof FeeePlanError) return fail(err.message, 400);
    throw err;
  }
}
