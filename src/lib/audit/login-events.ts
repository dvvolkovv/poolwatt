// Журнал попыток входа — ред. 7 §1.
//
// Одна строка на каждую попытку — удачную и неудачную, — и на каждый отказ в
// сверке сеанса. Что сюда не попадает никогда: пароль и код второго фактора.
// Функция их и не принимает — у записи просто нет таких полей.
//
// Ник пишется целиком, только если учётки с ним нет и он подходит под правило
// ников сайта. Иначе — «<не ник>», его длина и первые три знака: в поле ника
// по ошибке вводят пароль, и целиком он здесь лечь не должен. Если учётка
// есть, пишется её id, а не введённая строка.
//
// Ограничения частоты пока нет, поэтому каждая неудачная попытка — строка.
// Предел по адресу — отдельное решение владельца.

import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { AccountRefusal } from "@/lib/account-state/account-state";

export type LoginMethod = "password" | "v1" | "talerid" | "session";

export type LoginOutcome =
  | "ok"
  | "wrong-password"
  | "locked"
  | "blocked"
  | "two-factor-required"
  | "two-factor-invalid"
  | "no-account"
  | `session-refused-${AccountRefusal}`;

export const LOGIN_OUTCOMES: readonly LoginOutcome[] = [
  "ok",
  "wrong-password",
  "locked",
  "blocked",
  "two-factor-required",
  "two-factor-invalid",
  "no-account",
  "session-refused-blocked",
  "session-refused-stale-token",
  "session-refused-no-account",
];

export const NOT_A_LOGIN = "<не ник>";

/** Правило ников сайта — то же, что в `usernameSchema` (`src/lib/validation.ts`). */
const NICK_RULE = /^[a-z0-9_-]{3,30}$/i;

/** Сколько дней журнал входов держится; старше — убирает воркер. */
export const LOGIN_EVENT_KEEP_DAYS = 180;

export type TypedLogin = { login: string | null; loginLength: number | null; loginPrefix: string | null };

/** Как записать введённое в поле ника, когда учётки с таким ником нет. */
export function describeTypedLogin(typed: unknown): TypedLogin {
  const value = typeof typed === "string" ? typed.trim() : "";
  if (NICK_RULE.test(value)) return { login: value.toLowerCase(), loginLength: null, loginPrefix: null };
  // Длина и три знака — в знаках, а не в единицах UTF-16: «первые три знака»
  // не должны резать суррогатную пару пополам.
  const chars = Array.from(value);
  return { login: NOT_A_LOGIN, loginLength: chars.length, loginPrefix: chars.slice(0, 3).join("") };
}

export type LoginEventInput = {
  method: LoginMethod;
  outcome: LoginOutcome;
  /** Учётка, если она есть. Тогда введённая строка не пишется. */
  userId?: string | null;
  /** Что ввели в поле ника, если учётки нет. */
  typedLogin?: unknown;
  ip: string | null;
  userAgent: string | null;
};

/** Строка для `LoginEvent.create` — отдельно, чтобы тест видел её целиком. */
export function loginEventRow(input: LoginEventInput): Prisma.LoginEventUncheckedCreateInput {
  const known = input.userId ?? null;
  const typed = known ? { login: null, loginLength: null, loginPrefix: null } : describeTypedLogin(input.typedLogin);
  return {
    method: input.method,
    outcome: input.outcome,
    userId: known,
    ...typed,
    ip: input.ip,
    userAgent: input.userAgent ? input.userAgent.slice(0, 200) : null,
  };
}

/**
 * Записать попытку. Удачный вход заодно ставит учётке `lastLoginAt` и
 * `lastLoginIp` — в одной транзакции со строкой журнала.
 *
 * Упавшая запись входа не роняет: человек, у которого верный пароль, не должен
 * получать отказ из-за журнала. Но молча это не проходит — в лог процесса.
 */
export async function recordLoginEvent(input: LoginEventInput): Promise<void> {
  const row = loginEventRow(input);
  try {
    if (input.outcome === "ok" && row.userId) {
      const userId = row.userId;
      await prisma.$transaction(async (tx) => {
        const event = await tx.loginEvent.create({ data: row, select: { at: true } });
        await tx.user.update({
          where: { id: userId },
          data: { lastLoginAt: event.at, lastLoginIp: row.ip ?? null },
        });
      });
      return;
    }
    await prisma.loginEvent.create({ data: row });
  } catch (error) {
    console.error("[login-events] не удалось записать попытку входа", input.method, input.outcome, error);
  }
}

/** Уборка воркера: строки старше 180 дней. Единственное удаление из журнала. */
export async function purgeLoginEvents(now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - LOGIN_EVENT_KEEP_DAYS * 86_400_000);
  const { count } = await prisma.loginEvent.deleteMany({ where: { at: { lt: cutoff } } });
  return count;
}
