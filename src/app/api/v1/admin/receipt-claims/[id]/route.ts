// PATCH /v1/admin/receipt-claims/{id} — ТЗ §46, O-7.
//
// Отказ по возвращённому чеку. Причина обязательна и не короткая: бухгалтеру
// нужно, с чем работать дальше, а «не согласны» — это не причина.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, forbidden, ok, operatorUser, parseBody } from "@/lib/exchange/api";
import { rejectClaim } from "@/lib/receipts/receipt-correction";
import { adminFromRequest, recordAdminActionOrLog } from "@/lib/audit/admin-log";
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
  try {
    await rejectClaim(operator.id, id, parsed.data.reason);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return fail(message.slice(0, 400), /not found|no such/i.test(message) ? 404 : 409);
  }
  await recordAdminActionOrLog({
    actor: adminFromRequest(operator.id, req),
    action: "receipt-claim.rejected",
    targetType: "ReceiptClaim",
    targetId: id,
    before,
    after: await prisma.receiptClaim.findUnique({ where: { id } }),
  });
  return ok({ claim: { id, status: "REJECTED" } });
}
