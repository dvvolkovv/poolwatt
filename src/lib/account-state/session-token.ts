// Сверка сеанса браузера с базой — пункт 6 дополнения от 2026-12-16,
// исправленный пунктом 0 ред. 5 (выписка отличается от сверки).
//
// Вынесено из `src/lib/auth.ts` отдельным модулем по одной причине: колбэк
// внутри `NextAuth({…})` из теста не вызвать, а проверять здесь надо именно
// поведение, а не намерение.

import type { Role } from "@prisma/client";
import {
  accountRefusal,
  issuanceRefusal,
  readAccountState,
  tokenVersionOf,
  type AccountRefusal,
  type AccountState,
} from "./account-state";
import { recordLoginEvent } from "@/lib/audit/login-events";
import { currentRequestMeta } from "@/lib/audit/request-meta";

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
  return decide(token, (state) => accountRefusal(state, tokenVersionOf(token)), recordRefusal);
}

/** Окно, в котором отказ с тем же ключом пишется один раз (ревью 7b, Б9). */
export const REFUSAL_WINDOW_MS = 60_000;
const lastRefusalAt = new Map<string, number>();

/**
 * Писать ли отказ сверки: одна строка на (учётка, версия токена, причина) в
 * минуту, а не на каждый `auth()` — страница зовёт его по нескольку раз, и
 * закрытая учётка с открытой вкладкой давала бы поток строк. Память — в
 * процессе; перезапуск начинает окно заново, и это не страшно.
 */
export function refusalDue(key: string, now: number = Date.now()): boolean {
  const last = lastRefusalAt.get(key);
  if (last !== undefined && now - last < REFUSAL_WINDOW_MS) return false;
  lastRefusalAt.set(key, now);
  if (lastRefusalAt.size > 10_000) {
    for (const [k, at] of lastRefusalAt) if (now - at >= REFUSAL_WINDOW_MS) lastRefusalAt.delete(k);
  }
  return true;
}

/** Для тестов: забыть окна. */
export function resetRefusalWindows(): void {
  lastRefusalAt.clear();
}

/**
 * ред. 7 §1 — отказ в сверке сеанса тоже строка журнала входов:
 * `session-refused-<причина>`. Удачная сверка не пишется — это каждый запрос.
 * Учётки, которой нет, в журнале нет и по id: пишется ник из токена.
 */
async function recordRefusal(
  token: SessionToken,
  refusal: AccountRefusal,
  state: AccountState | null,
): Promise<void> {
  const who = state?.id ?? token.userId ?? token.sub ?? "?";
  if (!refusalDue(`${who}:${tokenVersionOf(token)}:${refusal}`)) return;
  await recordLoginEvent({
    method: "session",
    outcome: `session-refused-${refusal}`,
    userId: state?.id ?? null,
    typedLogin: token.username ?? null,
    ...(await currentRequestMeta()),
  });
}

/**
 * Выписать токен на входе — пункт 0 дополнения (ред. 5).
 *
 * Отличие от `refreshSessionToken` одно и оно принципиальное: версию здесь не с
 * чем сверять. Токен только что родился, поля версии в нём нет, и сверка считала
 * его нулевым — а у учётки, которой меняли пароль или роль, версия уже не ноль.
 * Получалось, что успешная проверка пароля кончалась отказом сеанса, то есть
 * войти было нельзя вовсе. Здесь проверяется только то, что на входе проверяемо,
 * — учётка есть и не закрыта, — а версия берётся из базы, и следующий запрос
 * сходится сам собой.
 */
export async function issueSessionToken<T extends SessionToken>(
  token: T,
): Promise<T | null> {
  return decide(token, issuanceRefusal);
}

/**
 * Общее для входа и для запроса: спросить базу, решить, переписать поля.
 *
 * Упавший запрос в базу — отказ, и отказ явный. Пропустить человека по одному
 * лишь токену значило бы снимать проверку ровно тогда, когда проверить нечем, а
 * дать исключению улететь в Auth.js — потерять разницу между «базы нет» и
 * «токен истёк».
 */
async function decide<T extends SessionToken>(
  token: T,
  refusalOf: (state: AccountState | null) => AccountRefusal | null,
  onRefusal?: (token: T, refusal: AccountRefusal, state: AccountState | null) => Promise<void>,
): Promise<T | null> {
  const userId = token.userId ?? token.sub ?? "";

  let state: AccountState | null;
  try {
    state = await readAccountState(userId);
  } catch (error) {
    // В логи, а не молча: иначе недоступная база выглядит как массовый выход
    // людей из своих сеансов без единого следа о причине.
    console.error("[session] не удалось свериться с базой — отказ", error);
    return null;
  }

  const refusal = refusalOf(state);
  if (refusal !== null) {
    if (onRefusal) await onRefusal(token, refusal, state);
    return null;
  }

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
