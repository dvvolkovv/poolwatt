"use server";

// Решения оператора по заявкам на аналитику (этап 5, часть «в»).
//
// Строка в `AdminAuditLog` пишется **внутри** транзакции решения: служба
// принимает писателя отдельным параметром, потому что сама она `admin-log`
// импортировать не может — его читает только граница запроса (сторож
// `client-address-imports.test.ts`). Здесь граница и есть.

import { revalidatePath } from "next/cache";
import { z } from "zod";

import {
  AnalyticsSubscriptionError,
  decideSubscription,
} from "@/lib/analytics/subscription-service";
import { adminFromAction, recordAdminAction } from "@/lib/audit/admin-log";
import { auth } from "@/lib/auth";
import { errorForLog, publicErrorMessage } from "@/lib/public-error";

export type ActionResult = { ok: true } | { ok: false; formError: string };

const schema = z.object({
  id: z.string().min(1),
  decision: z.enum(["approve", "reject"]),
  days: z.number().int().min(1).max(3650).nullable(),
  note: z.string().trim().max(2000).nullable(),
});

export async function decideAnalyticsAction(input: unknown): Promise<ActionResult> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, formError: parsed.error.issues[0]?.message ?? "Invalid input." };
  }

  const session = await auth();
  if (!session?.user) return { ok: false, formError: "Not authenticated." };
  if (session.user.role !== "ADMIN") return { ok: false, formError: "Operators only." };

  const adminId = session.user.id;
  const actor = await adminFromAction(adminId);

  try {
    await decideSubscription(
      adminId,
      parsed.data.id,
      {
        decision: parsed.data.decision,
        days: parsed.data.days ?? undefined,
        note: parsed.data.note,
      },
      (tx, rows) =>
        recordAdminAction(
          {
            actor,
            action: "analytics.subscription.decided",
            targetType: "AnalyticsSubscription",
            targetId: rows.after.id,
            before: rows.before,
            after: rows.after,
            details: rows.details,
          },
          tx,
        ),
    );
    revalidatePath("/[locale]/admin/analytics", "page");
    return { ok: true };
  } catch (err) {
    if (err instanceof AnalyticsSubscriptionError) {
      return { ok: false, formError: err.message };
    }
    console.error("[analytics] решение не сохранилось", errorForLog(err));
    return { ok: false, formError: publicErrorMessage(err, "Could not save.") };
  }
}
