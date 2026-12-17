// POST /v1/admin/reconciliation — ТЗ §16.11, O-7.
//
// Сверка реестра по требованию: та же, что ночью, но сейчас. Это главный
// довод за весь блок — проверку, которая была кнопкой, теперь можно
// поставить на расписание и позвать из внешней системы контроля.

import { fail, forbidden, ok, operatorUser } from "@/lib/exchange/api";
import type { NextRequest } from "next/server";
import { reconcileRegistry } from "@/lib/exchange/reconciliation-service";
import { adminFromRequest, recordAdminActionOrLog } from "@/lib/audit/admin-log";

export async function POST(req: NextRequest) {
  const operator = await operatorUser();
  if (!operator) return forbidden("Operator role required");

  try {
    const outcome = await reconcileRegistry({ scope: "manual" });
    const checked = outcome.checks.reduce((sum, c) => sum + c.checked, 0);
    // Та же строка журнала, что у кнопки на странице сверки.
    await recordAdminActionOrLog({
      actor: adminFromRequest(operator.id, req),
      action: "reconciliation.run",
      targetType: "Reconciliation",
      targetId: outcome.runId,
      details: { clean: outcome.ok, driftCount: outcome.driftCount, checked },
    });
    return ok({
      runId: outcome.runId,
      clean: outcome.ok,
      driftCount: outcome.driftCount,
      windowFrom: outcome.windowFrom,
      windowTo: outcome.windowTo,
      checked,
      // Проверка, которая ничего не сравнила, — это новость, поэтому число
      // сравнённого отдаётся по каждой проверке отдельно.
      checks: outcome.checks.map((c) => ({
        name: c.name,
        checked: c.checked,
        drifts: c.drifts.length,
      })),
    });
  } catch (err) {
    return fail(err instanceof Error ? err.message : "Reconciliation failed", 500);
  }
}
