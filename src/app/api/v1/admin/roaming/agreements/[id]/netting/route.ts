// POST /v1/admin/roaming/agreements/{id}/netting — ТЗ §8, O-7.
//
// Закрыть период по коридору: до какой даты и каким документом. Ссылка на
// документ обязательна — без неё закрытый период ничем не подтверждён.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, forbidden, ok, operatorUser, parseBody } from "@/lib/exchange/api";
import { netRoamingPeriod } from "@/lib/exchange/roaming-service";
import { adminFromRequest, recordAdminAction } from "@/lib/audit/admin-log";
import { prisma } from "@/lib/prisma";

const bodySchema = z.object({
  upTo: z.string().datetime(),
  reference: z.string().trim().min(2).max(200),
});

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const operator = await operatorUser();
  if (!operator) return forbidden("Operator role required");

  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  const { id } = await params;
  const upTo = new Date(parsed.data.upTo);
  const actor = adminFromRequest(operator.id, req);
  let result;
  try {
    // Взаимозачёт двигает кВт·ч между сетями, поэтому строка журнала идёт в
    // его же транзакции (ред. 7 §2): не легла — не было и зачёта.
    result = await prisma.$transaction(
      async (tx) => {
        const outcome = await netRoamingPeriod(
          {
            agreementId: id,
            upTo,
            reference: parsed.data.reference,
            actorUserId: operator.id,
          },
          tx,
        );
        await recordAdminAction(
          {
            actor,
            action: "roaming.netting.run",
            targetType: "RoamingAgreement",
            targetId: id,
            details: {
              upTo: upTo.toISOString(),
              reference: parsed.data.reference,
              closedSessions: outcome.closedSessions,
              deliveredKwh: outcome.deliveredKwh,
              feeKwh: outcome.feeKwh,
            },
          },
          tx,
        );
        return outcome;
      },
      { timeout: 60_000 },
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return fail(message.slice(0, 400), /not found|no such/i.test(message) ? 404 : 400);
  }
  return ok({
    closedSessions: result.closedSessions,
    deliveredKwh: result.deliveredKwh,
    feeKwh: result.feeKwh,
  });
}
