// Вход по паролю с записью в журнал входов — ред. 7 §1.
//
// Через эту функцию ходят обе двери пароля: форма браузера (`authorize` в
// `src/lib/auth.ts`) и `POST /v1/auth/login`. Каждая попытка — одна строка
// `LoginEvent`, удачная и неудачная. Пароль и код второго фактора в журнал не
// передаются вовсе: `recordLoginEvent` получает только введённый ник.

import { checkCredentials, type CredentialsOutcome } from "./credentials";
import { recordLoginEvent } from "@/lib/audit/login-events";
import { requestMeta } from "@/lib/audit/client-address";

export async function signInWithPassword(
  raw: unknown,
  ctx: { method: "password" | "v1"; headers: Headers },
): Promise<CredentialsOutcome> {
  const check = await checkCredentials(raw);
  const typed = (raw as { username?: unknown } | null)?.username;
  await recordLoginEvent({
    method: ctx.method,
    outcome: check.event,
    userId: check.userId,
    typedLogin: typed,
    ...requestMeta(ctx.headers),
  });
  return check.result;
}
