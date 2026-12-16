// Сверка сеанса браузера с базой — пункт 6 дополнения от 2026-12-16.
//
// Вынесено из `src/lib/auth.ts` отдельным модулем по одной причине: колбэк
// внутри `NextAuth({…})` из теста не вызвать, а проверять здесь надо именно
// поведение, а не намерение.

import type { Role } from "@prisma/client";
import { accountRefusal, readAccountState, tokenVersionOf } from "./account-state";

/** То, что сайт кладёт в JWT. Поля Auth.js (`sub`, `name`) приходят вместе. */
export type SessionToken = {
  sub?: string;
  name?: string | null;
  userId?: string;
  username?: string;
  role?: Role;
  hasEmail?: boolean;
  tokenVersion?: number;
};

/**
 * Освежить токен по базе или отказать.
 *
 * `null` для Auth.js значит «сеанса нет»: кука сеанса чистится, и следующий же
 * запрос приходит неизвестным. Поэтому и блокировка, и смена пароля, и
 * понижение роли действуют на следующем запросе, а не через 30 суток.
 *
 * Роль, ник и признак почты переписываются из базы, а не остаются снимком:
 * права `/v1`, серверных действий, нарядов и заявок читаются из сеанса, и
 * снимок месячной давности был бы тем самым правом, которого уже нет.
 */
export async function refreshSessionToken<T extends SessionToken>(
  token: T,
): Promise<T | null> {
  const userId = token.userId ?? token.sub ?? "";
  const state = await readAccountState(userId);
  if (accountRefusal(state, tokenVersionOf(token)) !== null) return null;

  return {
    ...token,
    sub: state!.id,
    userId: state!.id,
    username: state!.username,
    role: state!.role,
    hasEmail: state!.email != null,
    tokenVersion: state!.tokenVersion,
  };
}
