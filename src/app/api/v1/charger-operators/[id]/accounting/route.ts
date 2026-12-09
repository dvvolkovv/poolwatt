// GET, PUT /v1/charger-operators/{id}/accounting — ТЗ §46, US-46, O-7.
//
// Реквизиты сети, которыми подписан каждый её чек и счёт, и список
// документов, возвращённых в поддержку. До этого прогона реквизиты
// правились только с нашей страницы: бухгалтерия сети, которая ведёт
// учёт в своей системе, не могла ни прочитать их, ни поправить ставку НДС.
//
// Читать может и бухгалтер §47 (`finance.read`), править — только владелец:
// реквизиты это подпись сети, а не рабочая запись. Правило в сервисе.

import type { NextRequest } from "next/server";
import { cabinetError, notFound, ok, parseBody, staffUser } from "@/lib/exchange/api";
import {
  readRequisites,
  requisitesSchema,
  saveRequisites,
} from "@/lib/accounting/requisites";
import { ReceiptClaimError, readClaimsForOperator } from "@/lib/receipts/receipt-claims";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const { id } = await params;
  const view = await readRequisites(id, actor.user.id, actor.user.role === "ADMIN");
  if (!view) return notFound();

  // Претензии §46 читаются тем же правом, поэтому идут тем же ответом: это
  // одна картина — чем сеть подписывается и что по её документам открыто.
  let claims: Awaited<ReturnType<typeof readClaimsForOperator>> = [];
  try {
    claims = await readClaimsForOperator(id, actor.user.id);
  } catch (err) {
    if (!(err instanceof ReceiptClaimError)) throw err;
  }

  return ok({
    operator: view.operator,
    requisites: view.requisites,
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
}

export async function PUT(req: NextRequest, { params }: Params) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const parsed = await parseBody(req, requisitesSchema);
  if ("response" in parsed) return parsed.response;

  const { id } = await params;
  try {
    await saveRequisites(id, actor.user.id, actor.user.role === "ADMIN", parsed.data);
  } catch (err) {
    return cabinetError(err);
  }

  const view = await readRequisites(id, actor.user.id, actor.user.role === "ADMIN");
  return ok({ requisites: view?.requisites ?? null });
}
