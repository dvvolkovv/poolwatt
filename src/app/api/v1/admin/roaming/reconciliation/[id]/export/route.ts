// GET /v1/admin/roaming/reconciliation/<id>/export — выгрузка расхождений
// периода, задача 1.2.5.
//
// Только чтение: ни одного поля эта выгрузка не меняет, поэтому строки
// `AdminAuditLog` у неё нет (ред. 7 §2 — журнал про действия, изменяющие
// состояние). Права сверяются здесь, в самом маршруте, а не только в странице:
// адрес открывается ссылкой напрямую.

import { forbidden, notFound, operatorUser } from "@/lib/exchange/api";
import {
  readReconciliationPeriod,
  reconciliationCsvFilename,
  renderReconciliationCsv,
} from "@/lib/emsp/reconciliation-view";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const operator = await operatorUser();
  if (!operator) return forbidden("Operator role required");

  const { id } = await params;
  const detail = await readReconciliationPeriod(id);
  if (!detail) return notFound("Reconciliation period not found");

  const csv = renderReconciliationCsv(detail.period, detail.items);
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${reconciliationCsvFilename(detail.period)}"`,
      "Cache-Control": "no-store",
    },
  });
}
