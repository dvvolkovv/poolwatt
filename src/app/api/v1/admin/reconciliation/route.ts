// POST /v1/admin/reconciliation — ТЗ §16.11, O-7.
//
// Сверка реестра по требованию: та же, что ночью, но сейчас. Это главный
// довод за весь блок — проверку, которая была кнопкой, теперь можно
// поставить на расписание и позвать из внешней системы контроля.

import { fail, forbidden, ok, operatorUser } from "@/lib/exchange/api";
import { reconcileRegistry } from "@/lib/exchange/reconciliation-service";

export async function POST() {
  const operator = await operatorUser();
  if (!operator) return forbidden("Operator role required");

  try {
    const outcome = await reconcileRegistry({ scope: "manual" });
    return ok({
      runId: outcome.runId,
      clean: outcome.ok,
      driftCount: outcome.driftCount,
      windowFrom: outcome.windowFrom,
      windowTo: outcome.windowTo,
      checked: outcome.checks.reduce((sum, c) => sum + c.checked, 0),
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
