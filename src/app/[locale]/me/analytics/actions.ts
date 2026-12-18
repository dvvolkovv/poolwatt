"use server";

// Витрина аналитики (этап 5, часть «в»): заявка на подписку.
//
// Покупки здесь нет и быть не может, пока закрыт гейт `analyticsBillingOpen`:
// эквайринга нет, и запись «оплачено» была бы записью о платеже, которого не
// было. Поэтому действие одно — оставить заявку, решение принимает оператор.

import { revalidatePath } from "next/cache";
import { z } from "zod";

import { requestSubscription, AnalyticsSubscriptionError } from "@/lib/analytics/subscription-service";
import { auth } from "@/lib/auth";
import { errorForLog, publicErrorMessage } from "@/lib/public-error";

export type AnalyticsActionResult = { ok: true } | { ok: false; formError: string };

const schema = z.object({
  plan: z.enum(["explorer", "pro", "enterprise"]),
  note: z.string().trim().max(2000).nullable(),
});

export async function requestAnalyticsAction(
  input: unknown,
): Promise<AnalyticsActionResult> {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, formError: parsed.error.issues[0]?.message ?? "Invalid input." };
  }

  const session = await auth();
  if (!session?.user) return { ok: false, formError: "Not authenticated." };

  try {
    await requestSubscription(session.user.id, parsed.data.plan, parsed.data.note);
    revalidatePath("/[locale]/me/analytics", "page");
    return { ok: true };
  } catch (err) {
    if (err instanceof AnalyticsSubscriptionError) {
      return { ok: false, formError: err.message };
    }
    console.error("[analytics] заявка не сохранилась", errorForLog(err));
    return { ok: false, formError: publicErrorMessage(err, "Could not save.") };
  }
}
