"use server";

// §16.11 — let the operator run the check without waiting for the night.

import { revalidatePath } from "next/cache";
import { auth } from "@/lib/auth";
import { reconcileRegistry } from "@/lib/exchange/reconciliation-service";
import { adminFromAction, recordAdminActionOrLog } from "@/lib/audit/admin-log";

export type ReconcileActionResult =
  | { ok: true; driftCount: number; checked: number }
  | { ok: false; error: string };

export async function runReconciliationNow(): Promise<ReconcileActionResult> {
  const session = await auth();
  if (!session?.user || session.user.role !== "ADMIN") return { ok: false, error: "Not allowed." };

  try {
    const outcome = await reconcileRegistry({ scope: "manual" });
    const checked = outcome.checks.reduce((sum, c) => sum + c.checked, 0);
    // Одной сущности у сверки нет: цель — сам прогон, итог — в `details`.
    await recordAdminActionOrLog({
      actor: await adminFromAction(session.user.id),
      action: "reconciliation.run",
      targetType: "Reconciliation",
      targetId: outcome.runId,
      details: { clean: outcome.ok, driftCount: outcome.driftCount, checked },
    });
    revalidatePath("/[locale]/admin/reconciliation", "page");
    return { ok: true, driftCount: outcome.driftCount, checked };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Reconciliation failed." };
  }
}
