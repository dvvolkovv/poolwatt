// PATCH /v1/admin/receipt-claims/{id} — ТЗ §46, O-7.
//
// Отказ по возвращённому чеку. Причина обязательна и не короткая: бухгалтеру
// нужно, с чем работать дальше, а «не согласны» — это не причина.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, forbidden, ok, operatorUser, parseBody } from "@/lib/exchange/api";
import { rejectClaim } from "@/lib/receipts/receipt-correction";
import { adminFromRequest, recordAdminAction } from "@/lib/audit/admin-log";
import { prisma } from "@/lib/prisma";

const bodySchema = z.object({
  status: z.literal("REJECTED"),
  reason: z.string().trim().min(10).max(2000),
});

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const operator = await operatorUser();
  if (!operator) return forbidden("Operator role required");

  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  const { id } = await params;
  const before = await prisma.receiptClaim.findUnique({ where: { id } });
  const actor = adminFromRequest(operator.id, req);
  try {
    // Строка журнала идёт внутри транзакции отказа (ред. 7 §2). «После» берём
    // из того, что записали: читать строку заново значило бы показать в
    // журнале чужую правку, успевшую пройти между действием и чтением.
    await rejectClaim(operator.id, id, parsed.data.reason, (tx, outcome) =>
      recordAdminAction(
        {
          actor,
          action: "receipt-claim.rejected",
          targetType: "ReceiptClaim",
          targetId: id,
          before,
          after: { status: "REJECTED", resolution: outcome.reason },
        },
        tx,
      ),
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return fail(message.slice(0, 400), /not found|no such/i.test(message) ? 404 : 409);
  }
  return ok({ claim: { id, status: "REJECTED" } });
}
