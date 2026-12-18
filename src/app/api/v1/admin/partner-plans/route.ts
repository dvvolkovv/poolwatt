// PUT /v1/admin/partner-plans — ТЗ §53, O-7.
//
// Кого поставить на план и что написать поверх него для конкретного
// участника. План принадлежит либо компании, либо сети зарядок — не обоим:
// это проверяет сервис, и второго ответа быть не должно.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, forbidden, ok, operatorUser, parseBody } from "@/lib/exchange/api";
import { FeeePlanError, assignPartnerPlan } from "@/lib/pricing/fee-plan-service";
import { FeatureClosedError } from "@/lib/exchange/gates";
import { adminFromRequest, recordAdminAction } from "@/lib/audit/admin-log";
import { prisma } from "@/lib/prisma";

const pct = z.number().min(0).max(100);

const bodySchema = z.object({
  planId: z.string().min(1),
  companyId: z.string().min(1).nullable().default(null),
  operatorId: z.string().min(1).nullable().default(null),
  overrideTradeFeePct: pct.nullable().default(null),
  overrideChargeFeePct: pct.nullable().default(null),
  overrideBookingFeePct: pct.nullable().default(null),
  note: z.string().trim().max(200).nullable().default(null),
});

export async function PUT(req: NextRequest) {
  const operator = await operatorUser();
  if (!operator) return forbidden("Operator role required");

  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  try {
    const body = parsed.data;
    // §53 «Индивидуальные условия» — поверх плана пишется только то, что
    // назвали: не присланная ставка остаётся плановой, а не нулём.
    const overrides: Record<string, number> = {};
    if (body.overrideTradeFeePct != null) overrides.tradeFeePct = body.overrideTradeFeePct;
    if (body.overrideChargeFeePct != null) overrides.chargeFeePct = body.overrideChargeFeePct;
    if (body.overrideBookingFeePct != null) overrides.bookingFeePct = body.overrideBookingFeePct;

    const before = body.companyId
      ? await prisma.partnerPlan.findUnique({ where: { companyId: body.companyId } })
      : body.operatorId
        ? await prisma.partnerPlan.findUnique({ where: { operatorId: body.operatorId } })
        : null;
    const actor = adminFromRequest(operator.id, req);
    const assigned = await assignPartnerPlan(
      {
        planId: body.planId,
        companyId: body.companyId ?? undefined,
        operatorId: body.operatorId ?? undefined,
        overrides,
        note: body.note,
      },
      // Имя действия общее со страницей «Тарифы»: это одно и то же действие.
      (tx, row) =>
        recordAdminAction(
          {
            actor,
            action: "fee-plan.assigned",
            targetType: "PartnerPlan",
            targetId: row.id,
            before,
            after: row,
            details: overrides,
          },
          tx,
        ),
    );
    return ok({ partnerPlan: { id: assigned.id, planId: assigned.planId } });
  } catch (err) {
    if (err instanceof FeatureClosedError) return fail(err.message, 503);
    if (err instanceof FeeePlanError) {
      return fail(err.message, /no such|not found/i.test(err.message) ? 404 : 400);
    }
    throw err;
  }
}
