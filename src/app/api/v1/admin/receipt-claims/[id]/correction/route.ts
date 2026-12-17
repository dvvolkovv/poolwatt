// POST /v1/admin/receipt-claims/{id}/correction — ТЗ §46, O-7.
//
// Исправление чека по регламенту: выписывается новая версия документа, а
// старая остаётся — чек не правится задним числом, иначе напечатанное
// однажды переставало бы совпадать с тем, что у человека на руках.
//
// Ключ идемпотентности не нужен: исправление не двигает деньги, а повтор
// отобьётся самой претензией — она уже не открыта.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, forbidden, ok, operatorUser, parseBody } from "@/lib/exchange/api";
import { correctReceipt } from "@/lib/receipts/receipt-correction";
import { adminFromRequest, recordAdminActionOrLog } from "@/lib/audit/admin-log";
import { prisma } from "@/lib/prisma";

const bodySchema = z.object({
  changes: z
    .array(
      z.object({
        field: z.string().min(1).max(60),
        after: z.union([z.string().max(300), z.number(), z.null()]),
      }),
    )
    .min(1)
    .max(12),
  note: z.string().trim().max(2000).optional(),
});

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const operator = await operatorUser();
  if (!operator) return forbidden("Operator role required");

  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  const { id } = await params;
  const before = await prisma.receiptClaim.findUnique({ where: { id } });
  let result;
  try {
    result = await correctReceipt(operator.id, {
      claimId: id,
      changes: parsed.data.changes,
      note: parsed.data.note,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return fail(message.slice(0, 400), /not found|no such/i.test(message) ? 404 : 409);
  }
  // Вне try: запись журнала не бросает (ревью 7b, Б3) — её сбой идёт в лог, а
  // ответ остаётся ответом удачного действия, не «претензия не найдена».
  await recordAdminActionOrLog({
    actor: adminFromRequest(operator.id, req),
    action: "receipt.corrected",
    targetType: "ReceiptClaim",
    targetId: id,
    before,
    after: await prisma.receiptClaim.findUnique({ where: { id } }),
    details: {
      correctionId: result.correctionId,
      issuedReceiptId: result.issuedReceiptId,
      fields: parsed.data.changes.map((c) => c.field).join(","),
    },
  });
  return ok({ issuedReceiptId: result.issuedReceiptId }, 201);
}
