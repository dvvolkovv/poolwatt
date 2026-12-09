// POST, GET /v1/receipt-claims — ТЗ §46, O-7.
//
// «Ошибочный чек или счёт бухгалтер возвращает в поддержку Poolwatt» — это и
// есть претензия. До этого прогона она подавалась только с нашей страницы, и
// бухгалтерия сети не могла вернуть документ из своей системы.
//
// Ключ идемпотентности не нужен: претензия не двигает ни деньги, ни
// киловатт-часы, а повторная по тому же чеку отбивается самим сервисом —
// открытая претензия на документ одна.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { cabinetError, fail, ok, parseBody, staffUser } from "@/lib/exchange/api";
import {
  ReceiptClaimError,
  fileReceiptClaim,
  readClaimsForOperator,
} from "@/lib/receipts/receipt-claims";

const bodySchema = z.object({
  receiptId: z.string().min(1),
  reason: z.enum(["REQUISITES", "VAT", "SESSION_DETAILS", "AMOUNTS", "OTHER"]),
  /** Короткое «неверно» поддержке не поможет: сервис требует десять знаков. */
  comment: z.string().trim().min(10).max(2000),
});

export async function GET(req: NextRequest) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const operatorId = new URL(req.url).searchParams.get("operatorId");
  if (!operatorId) return fail("operatorId is required", 400);

  try {
    const claims = await readClaimsForOperator(operatorId, actor.user.id);
    return ok({
      claims: claims.map((c) => ({
        id: c.id,
        receiptId: c.receiptId,
        receiptNumber: c.receiptNumber,
        reason: c.reason,
        comment: c.comment,
        status: c.status,
        resolution: c.resolution,
        resolvedAt: c.resolvedAt?.toISOString() ?? null,
        createdAt: c.createdAt.toISOString(),
        issuedReceiptId: c.issuedReceiptId,
        issuedReceiptNumber: c.issuedReceiptNumber,
      })),
    });
  } catch (err) {
    if (err instanceof ReceiptClaimError) return fail(err.message, 403);
    throw err;
  }
}

export async function POST(req: NextRequest) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  try {
    const claim = await fileReceiptClaim(actor.user.id, parsed.data);
    return ok(
      {
        claim: {
          id: claim.id,
          receiptId: claim.receiptId,
          reason: claim.reason,
          status: claim.status,
          createdAt: claim.createdAt.toISOString(),
        },
      },
      201,
    );
  } catch (err) {
    if (err instanceof ReceiptClaimError) {
      // Вторая открытая претензия по тому же чеку — состояние, а не ошибка
      // запроса: 409, как у всех «уже есть».
      if (/already/i.test(err.message)) return fail(err.message, 409);
      if (/do not keep|not in your scope/i.test(err.message)) return fail(err.message, 403);
    }
    return cabinetError(err);
  }
}
