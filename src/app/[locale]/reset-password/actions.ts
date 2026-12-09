"use server";

import { resetPasswordSchema } from "@/lib/validation";
import { ResetError, resetPasswordByToken } from "@/lib/password-reset";

export type ResetState = {
  fieldErrors?: { newPassword?: string };
  formError?: string;
  ok?: boolean;
};

export async function resetPasswordAction(
  _prev: ResetState,
  formData: FormData,
): Promise<ResetState> {
  const raw = {
    token: String(formData.get("token") ?? ""),
    newPassword: String(formData.get("newPassword") ?? ""),
  };
  const parsed = resetPasswordSchema.safeParse(raw);
  if (!parsed.success) {
    const f: ResetState["fieldErrors"] = {};
    for (const issue of parsed.error.issues) {
      if (issue.path[0] === "newPassword") f.newPassword = issue.message;
    }
    return { fieldErrors: f };
  }

  try {
    // Правило и запись живут в сервисе: его же зовёт
    // `POST /v1/auth/password-reset/confirm`.
    await resetPasswordByToken(parsed.data.token, parsed.data.newPassword);
  } catch (err) {
    if (err instanceof ResetError) return { formError: err.message };
    throw err;
  }

  return { ok: true };
}
