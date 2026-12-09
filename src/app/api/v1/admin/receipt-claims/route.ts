// GET /v1/admin/receipt-claims?status= — ТЗ §46, O-7.
//
// Чеки, возвращённые в поддержку. По умолчанию — открытые.

import type { NextRequest } from "next/server";
import { ReceiptClaimStatus } from "@prisma/client";
import { fail, forbidden, ok, operatorUser } from "@/lib/exchange/api";
import { readClaimQueueView } from "@/lib/admin/queues";

export async function GET(req: NextRequest) {
  const operator = await operatorUser();
  if (!operator) return forbidden("Operator role required");

  const raw = new URL(req.url).searchParams.get("status");
  if (raw && !Object.values(ReceiptClaimStatus).includes(raw as ReceiptClaimStatus)) {
    return fail(`status must be one of ${Object.values(ReceiptClaimStatus).join(", ")}`, 400);
  }

  const status = (raw as ReceiptClaimStatus | null) ?? ReceiptClaimStatus.OPEN;
  return ok({ claims: await readClaimQueueView(status) });
}
