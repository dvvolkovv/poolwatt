// Вход по паролю с записью в журнал входов — ред. 7 §1.
//
// Через эту функцию ходят обе двери пароля: форма браузера (`authorize` в
// `src/lib/auth.ts`) и `POST /v1/auth/login`. Каждая попытка — одна строка
// `LoginEvent`, удачная и неудачная. Пароль и код второго фактора в журнал не
// передаются вовсе: `recordLoginEvent` получает только введённый ник.

import { checkCredentials, type CredentialsOutcome } from "./credentials";
import { recordLoginEvent } from "@/lib/audit/login-events";
import { requestMeta } from "@/lib/audit/client-address";

type SignInContext = { method: "password" | "v1"; headers: Headers };

/** Вход формой браузера: каждая попытка — строка сразу, удачная тоже. */
export async function signInWithPassword(raw: unknown, ctx: SignInContext): Promise<CredentialsOutcome> {
  const attempt = await beginPasswordSignIn(raw, ctx);
  if (attempt.result.ok) await attempt.finishSuccess("ok");
  return attempt.result;
}

export type PasswordSignIn = {
  result: CredentialsOutcome;
  /**
   * Дописать удачную проверку пароля, когда стало ясно, чем кончился вход:
   * «ok» — и `lastLoginAt` — только когда вход действительно дал доступ.
   */
  finishSuccess: (outcome: "ok" | "token-refused") => Promise<void>;
};

/**
 * Проверка пароля, где удачный исход пишется позже (ревью 7b, Б8): `/v1`
 * выдаёт доступ токеном, и «ok» до `mintToken` значило бы вход, которого не
 * было, если токен не выписался. Неудачная попытка пишется сразу.
 */
export async function beginPasswordSignIn(raw: unknown, ctx: SignInContext): Promise<PasswordSignIn> {
  const check = await checkCredentials(raw);
  const typed = (raw as { username?: unknown } | null)?.username;
  const base = {
    method: ctx.method,
    userId: check.userId,
    typedLogin: typed,
    ...requestMeta(ctx.headers),
  };
  if (!check.result.ok) await recordLoginEvent({ ...base, outcome: check.event });
  return {
    result: check.result,
    finishSuccess: (outcome) => recordLoginEvent({ ...base, outcome }),
  };
}
