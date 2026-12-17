// Журнал попыток входа — ред. 7 §1.
//
// Одна строка на каждую попытку — удачную и неудачную, — и на каждый отказ в
// сверке сеанса. Что сюда не попадает никогда: пароль и код второго фактора.
// Функция их и не принимает — у записи просто нет таких полей.
//
// Введённая строка не пишется никогда (ревью 7b, dex-53 16.12, Б7). Если учётка
// есть — её id и снимок ника на момент входа. Если нет — только пометка и
// длина: «<вид ника>», когда строка подходит под правило ников (qwerty123 и
// ivan1985 проходят правило и бывают паролями), иначе «<не ник>». Прежние «три
// первых знака» были нашей формулировкой ред. 7 v2 и оказались началом пароля
// — убраны. Нет введённого ника вовсе (Taler ID, токен без ника) — пусто.
//
// Учётка в строке — просто id, без внешнего ключа (Б6): удаление учётки не
// должно обезличивать её входы.
//
// Ограничения частоты пока нет, поэтому каждая неудачная попытка — строка.
// Предел по адресу — отдельное решение владельца.

import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { AccountRefusal } from "@/lib/account-state/account-state";
import type { TalerIdRefusal } from "@/lib/talerid/resolve-user";

export type LoginMethod = "password" | "v1" | "talerid" | "session";

export type LoginOutcome =
  | "ok"
  | "wrong-password"
  | "locked"
  | "blocked"
  | "two-factor-required"
  | "two-factor-invalid"
  | "no-account"
  /** /v1: пароль верный, но токен не выписан (правила кабинета или сбой). */
  | "token-refused"
  /** Taler ID: отказ по своей причине, а не «учётки нет» на любой отказ (Б8). */
  | "talerid-email-taken"
  | "talerid-taken"
  | "talerid-already-linked"
  | `session-refused-${AccountRefusal}`;

export const LOGIN_OUTCOMES: readonly LoginOutcome[] = [
  "ok",
  "wrong-password",
  "locked",
  "blocked",
  "two-factor-required",
  "two-factor-invalid",
  "no-account",
  "token-refused",
  "talerid-email-taken",
  "talerid-taken",
  "talerid-already-linked",
  "session-refused-blocked",
  "session-refused-stale-token",
  "session-refused-no-account",
];

/** Исход входа Taler ID по причине отказа. */
export const TALERID_OUTCOME: Record<TalerIdRefusal, LoginOutcome> = {
  email_taken: "talerid-email-taken",
  talerid_taken: "talerid-taken",
  already_linked: "talerid-already-linked",
};

export const NOT_A_LOGIN = "<не ник>";
/** Строка по правилу ников, но учётки с ней нет — тоже только длина. */
export const NICK_NO_ACCOUNT = "<вид ника>";

/** Правило ников сайта — то же, что в `usernameSchema` (`src/lib/validation.ts`). */
const NICK_RULE = /^[a-z0-9_-]{3,30}$/i;

/** Сколько дней журнал входов держится; старше — убирает воркер. */
export const LOGIN_EVENT_KEEP_DAYS = 180;

export type TypedLogin = { login: string | null; loginLength: number | null };

/**
 * Управляющие знаки и NUL — вон до записи: Postgres не примет NUL в TEXT, и
 * вся строка журнала пропала бы из-за одного знака в user-agent.
 */
export function cleanText(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
}

/** Как записать введённое в поле ника, когда учётки с таким ником нет. */
export function describeTypedLogin(typed: unknown): TypedLogin {
  if (typeof typed !== "string") return { login: null, loginLength: null };
  const value = cleanText(typed).trim();
  if (value === "") return { login: null, loginLength: null };
  // Длина — в знаках, а не в единицах UTF-16.
  const length = Array.from(value).length;
  return { login: NICK_RULE.test(value) ? NICK_NO_ACCOUNT : NOT_A_LOGIN, loginLength: length };
}

export type LoginEventInput = {
  method: LoginMethod;
  outcome: LoginOutcome;
  /** Учётка, если она есть. Тогда введённая строка не пишется. */
  userId?: string | null;
  /** Ник учётки на момент входа — снимок; без него запись спросит базу. */
  username?: string | null;
  /** Что ввели в поле ника, если учётки нет. */
  typedLogin?: unknown;
  ip: string | null;
  userAgent: string | null;
};

/** Строка для `LoginEvent.create` — отдельно, чтобы тест видел её целиком. */
export function loginEventRow(input: LoginEventInput): Prisma.LoginEventUncheckedCreateInput {
  const known = input.userId ?? null;
  const typed = known ? { login: null, loginLength: null } : describeTypedLogin(input.typedLogin);
  const username = known && input.username ? cleanText(input.username).slice(0, 64) || null : null;
  const ip = input.ip ? cleanText(input.ip).slice(0, 64) || null : null;
  const userAgent = input.userAgent ? cleanText(input.userAgent).slice(0, 200) || null : null;
  return {
    method: input.method,
    outcome: input.outcome,
    userId: known,
    username,
    ...typed,
    ip,
    userAgent,
  };
}

/** Что из ошибки можно в лог: имя и код, без текста — в тексте бывают аргументы запроса (Б10). */
export function errorBrief(error: unknown): { name: string; code: string | null } {
  const e = error as { name?: unknown; code?: unknown } | null;
  return {
    name: typeof e?.name === "string" ? e.name : typeof error,
    code: typeof e?.code === "string" || typeof e?.code === "number" ? String(e.code) : null,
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
  let row = loginEventRow(input);
  try {
    if (row.userId && row.username == null) {
      const user = await prisma.user.findUnique({ where: { id: row.userId }, select: { username: true } });
      row = { ...row, username: user?.username ?? null };
    }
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
    console.error("[login-events] не удалось записать попытку входа", input.method, input.outcome, errorBrief(error));
    // Запасная строка — без ника, снимка и user-agent: попытка должна остаться
    // в журнале, даже если легла не вся (Б7).
    try {
      await prisma.loginEvent.create({
        data: { method: row.method, outcome: row.outcome, userId: row.userId, ip: row.ip ?? null },
      });
    } catch (again) {
      console.error("[login-events] запасная строка тоже не легла", input.method, input.outcome, errorBrief(again));
    }
  }
}

/** Сколько строк уборка удаляет за один заход: долгий DELETE держал бы таблицу. */
export const PURGE_BATCH = 5000;

/**
 * Уборка воркера: строки старше 180 дней. Единственное удаление из журнала.
 *
 * Время — базы, а не процесса (Б11): часы воркера не решают, что старо. `at`
 * хранится без пояса в UTC, поэтому и сравнивается с UTC. Пачками, пока есть.
 */
export async function purgeLoginEvents(): Promise<number> {
  let total = 0;
  for (let pass = 0; pass < 10_000; pass++) {
    const removed = await prisma.$executeRaw`
      DELETE FROM "LoginEvent" WHERE "id" IN (
        SELECT "id" FROM "LoginEvent"
        WHERE "at" < (now() AT TIME ZONE 'UTC') - make_interval(days => ${LOGIN_EVENT_KEEP_DAYS}::int)
        LIMIT ${PURGE_BATCH}
      )`;
    total += removed;
    if (removed < PURGE_BATCH) break;
  }
  return total;
}
