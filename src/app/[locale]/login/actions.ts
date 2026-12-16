"use server";

import { AuthError } from "next-auth";
import { getTranslations } from "next-intl/server";
import { signIn } from "@/lib/auth";
import { toLocale } from "@/lib/email-i18n";
import { LOCK_MINUTES } from "@/lib/two-factor/credentials";
import { loginSchema } from "@/lib/validation";

export type LoginFormState = {
  fieldErrors?: { username?: string; password?: string };
  formError?: string;
  /** §47: пароль верен, но аккаунт просит второй фактор. */
  needCode?: boolean;
};

export async function loginAction(
  _prev: LoginFormState,
  formData: FormData,
): Promise<LoginFormState> {
  const raw = {
    username: String(formData.get("username") ?? "").trim(),
    password: String(formData.get("password") ?? ""),
  };
  const code = String(formData.get("code") ?? "").trim();
  const locale = toLocale(String(formData.get("locale") ?? "en"));
  const t = await getTranslations({ locale, namespace: "auth.login" });

  const parsed = loginSchema.safeParse(raw);
  if (!parsed.success) {
    const f: LoginFormState["fieldErrors"] = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path[0];
      if (key === "username" || key === "password") f[key] = issue.message;
    }
    return { fieldErrors: f };
  }

  const callbackUrl = String(formData.get("callbackUrl") ?? `/${locale}/me`);

  try {
    await signIn("credentials", {
      username: parsed.data.username,
      password: parsed.data.password,
      code,
      redirectTo: callbackUrl,
    });
  } catch (err) {
    // Auth.js throws a NEXT_REDIRECT on success — that one we re-throw.
    if (
      err instanceof Error &&
      "digest" in err &&
      typeof err.digest === "string" &&
      err.digest.startsWith("NEXT_REDIRECT")
    ) {
      throw err;
    }
    if (err instanceof AuthError) {
      // §47 — «введите код» и «неверный пароль» разные ответы: первый
      // появляется только после верного пароля.
      const reason = (err as AuthError & { code?: string }).code;
      if (reason === "two_factor_required") return { needCode: true };
      if (reason === "two_factor_invalid") {
        return { needCode: true, formError: t("codeWrong") };
      }
      // §47 — дверь заперта. Говорим именно это: «неверный пароль» здесь был
      // бы ложью, из-за которой человек ищет ошибку в пароле.
      if (reason === "locked") {
        return { formError: t("locked", { minutes: LOCK_MINUTES }) };
      }
      // Закрытая учётка. «Неверный пароль» здесь тоже был бы ложью: пароль
      // верен, закрыта сама учётка, и человеку надо писать в поддержку, а не
      // перебирать пароли.
      if (reason === "blocked") return { formError: t("blocked") };
      return { formError: t("wrongCredentials") };
    }
    throw err;
  }

  // Unreachable — signIn() always redirects on success.
  return {};
}
