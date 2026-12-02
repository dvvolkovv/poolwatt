// Вход по нику, паролю и — если он включён — второму фактору §47.
//
// Живёт отдельно от `src/lib/auth.ts` по двум причинам: внутри провайдера
// Auth.js эту проверку не вызвать из теста, и у отказа здесь есть причина, а
// у `authorize()` — только null. Причина нужна форме: «введите код» и
// «неверный ник или пароль» — разные вещи, и путать их значит либо просить
// код у того, кто ошибся паролем, либо не просить его вовсе.

import { prisma } from "@/lib/prisma";
import { verifyPassword } from "@/lib/password";
import { loginSchema } from "@/lib/validation";
import { verifySecondFactor } from "./two-factor";

export type CredentialsRefusal = "invalid" | "two_factor_required" | "two_factor_invalid";

export type CredentialsOutcome =
  | {
      ok: true;
      user: { id: string; username: string; role: "USER" | "ADMIN"; hasEmail: boolean; name: string };
    }
  | { ok: false; reason: CredentialsRefusal };

export async function verifyCredentials(raw: unknown): Promise<CredentialsOutcome> {
  const parsed = loginSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, reason: "invalid" };
  const { username, password } = parsed.data;
  const code = typeof (raw as { code?: unknown }).code === "string"
    ? ((raw as { code: string }).code).trim()
    : "";

  const user = await prisma.user.findUnique({ where: { username } });
  // Нет хеша — аккаунт входит только через Taler ID.
  if (!user?.passwordHash) return { ok: false, reason: "invalid" };
  if (!(await verifyPassword(password, user.passwordHash))) {
    return { ok: false, reason: "invalid" };
  }

  const factor = await prisma.userTwoFactor.findUnique({
    where: { userId: user.id },
    select: { confirmedAt: true },
  });
  if (factor?.confirmedAt) {
    if (code === "") return { ok: false, reason: "two_factor_required" };
    if (!(await verifySecondFactor(user.id, code))) {
      return { ok: false, reason: "two_factor_invalid" };
    }
  }

  return {
    ok: true,
    user: {
      id: user.id,
      username: user.username,
      role: user.role,
      hasEmail: user.email != null,
      name: user.name ?? user.username,
    },
  };
}
