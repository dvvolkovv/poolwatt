"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { auth } from "@/lib/auth";
import {
  RequisitesError,
  requisitesSchema,
  saveRequisites,
} from "@/lib/accounting/requisites";
import { fileReceiptClaim } from "@/lib/receipts/receipt-claims";

export type SaveResult = { ok?: boolean; formError?: string; fieldErrors?: Record<string, string> };

/** §46 "Бухгалтерия партнёра" — only the network's owner edits its requisites. */
export async function saveOperatorAccounting(
  input: { operatorId: string } & Record<string, unknown>,
): Promise<SaveResult> {
  const session = await auth();
  if (!session?.user) return { formError: "Не авторизован" };

  // Разбор здесь — ради подписей под полями формы; правило и запись в журнал
  // живут в сервисе, которым пользуется и `PUT /v1/.../accounting`.
  const parsed = requisitesSchema.safeParse(input);
  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      fieldErrors[String(issue.path[0] ?? "_form")] = issue.message;
    }
    return { fieldErrors };
  }

  try {
    await saveRequisites(
      input.operatorId,
      session.user.id,
      session.user.role === "ADMIN",
      parsed.data,
    );
  } catch (err) {
    if (err instanceof RequisitesError) {
      return {
        formError: /not found/i.test(err.message) ? "Сеть не найдена" : "Это не ваша сеть",
      };
    }
    throw err;
  }

  revalidatePath(`/[locale]/me/charger-operator/[id]/accounting`, "page");
  return { ok: true };
}

// §46 — "Ошибочный чек или счёт бухгалтер возвращает в поддержку Poolwatt."
const claimSchema = z.object({
  receiptId: z.string().min(1),
  reason: z.enum(["REQUISITES", "VAT", "SESSION_DETAILS", "AMOUNTS", "OTHER"]),
  comment: z.string().trim().min(10).max(2000),
});

export async function fileReceiptClaimAction(
  input: unknown,
): Promise<{ ok: true } | { ok: false; formError: string }> {
  const parsed = claimSchema.safeParse(input);
  if (!parsed.success) {
    return { ok: false, formError: parsed.error.issues[0]?.message ?? "Invalid input." };
  }

  const session = await auth();
  if (!session?.user) return { ok: false, formError: "Not authenticated." };

  try {
    await fileReceiptClaim(session.user.id, parsed.data);
    revalidatePath("/[locale]/me/charger-operator/[id]/accounting", "page");
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      formError: err instanceof Error ? err.message : "Could not return the document.",
    };
  }
}
