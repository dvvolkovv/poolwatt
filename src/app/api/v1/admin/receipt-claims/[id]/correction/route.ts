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
import { adminFromRequest, recordAdminAction } from "@/lib/audit/admin-log";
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
  const actor = adminFromRequest(operator.id, req);
  let result;
  try {
    // Строка журнала — внутри транзакции исправления (ред. 7 §2): новый чек и
    // след о том, кто его выписал, появляются вместе или не появляются вовсе.
    result = await correctReceipt(
      operator.id,
      {
        claimId: id,
        changes: parsed.data.changes,
        note: parsed.data.note,
      },
      (tx, outcome) =>
        recordAdminAction(
          {
            actor,
            action: "receipt.corrected",
            targetType: "ReceiptClaim",
            targetId: id,
            before,
            after: { status: "CORRECTED" },
            details: {
              correctionId: outcome.correctionId,
              issuedReceiptId: outcome.issuedReceiptId,
              fields: parsed.data.changes.map((c) => c.field).join(","),
            },
          },
          tx,
        ),
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return fail(message.slice(0, 400), /not found|no such/i.test(message) ? 404 : 409);
  }
  return ok({ issuedReceiptId: result.issuedReceiptId }, 201);
}
