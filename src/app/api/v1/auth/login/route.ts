// POST /v1/auth/login — ТЗ §15, §47, O-7.
//
// Вход без браузера: ник, пароль и — если он включён — код §47. В ответ
// личный токен, тот же, что кабинет выдаёт кнопкой. Новой формы доступа не
// появляется: появляется вторая дорога к той, что уже есть.
//
// Пароль проверяет `signInWithPassword` (внутри — `checkCredentials`) — через неё ходит и браузер, поэтому
// и замок на попытки один, и его не обойти, зайдя не с той стороны.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, ok, parseBody, unauthorized } from "@/lib/exchange/api";
import { LOCK_MINUTES, lockSecondsLeft } from "@/lib/two-factor/credentials";
import { beginPasswordSignIn } from "@/lib/two-factor/sign-in";
import { SCOPES, TokenError, mintToken, type Scope } from "@/lib/api-tokens/token-service";

const bodySchema = z.object({
  username: z.string().trim().min(1).max(40),
  password: z.string().min(1).max(200),
  /** Шесть цифр §47; присылается, когда фактор включён. */
  code: z.string().trim().max(20).optional(),
  name: z.string().trim().min(1).max(60).default("api"),
  scopes: z
    .array(z.enum(SCOPES as unknown as [Scope, ...Scope[]]))
    .min(1)
    .max(SCOPES.length)
    .default(["read"]),
  expiresInDays: z.number().int().min(1).max(365).optional(),
});

export async function POST(req: NextRequest) {
  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;
  const { username, password, code, name, scopes, expiresInDays } = parsed.data;

  // ред. 7 §1 — каждая попытка, удачная и нет, пишет строку журнала входов.
  // Удачная — после выписки токена (ревью 7b, Б8): «ok» и lastLoginAt только
  // тогда, когда вход действительно дал доступ.
  const attempt = await beginPasswordSignIn(
    { username, password, code: code ?? "" },
    { method: "v1", headers: req.headers },
  );
  const outcome = attempt.result;

  if (!outcome.ok) {
    if (outcome.reason === "locked") {
      const seconds = (await lockSecondsLeft(username)) || LOCK_MINUTES * 60;
      const response = fail("too many attempts", 429, { retryAfter: seconds });
      response.headers.set("Retry-After", String(seconds));
      return response;
    }
    // §47 — «нужен код» приходит только после верного пароля: иначе ответ сам
    // подсказывал бы, что пароль угадан.
    // Закрытая учётка не получает личного токена: иначе закрытие гасило бы
    // только сеанс браузера — пункт 6 дополнения от 2026-12-16.
    if (outcome.reason === "blocked") return fail("account blocked", 403);
    if (outcome.reason === "two_factor_required") return fail("two_factor_required", 403);
    if (outcome.reason === "two_factor_invalid") return fail("two_factor_invalid", 403);
    return unauthorized("wrong nickname or password");
  }

  let minted: Awaited<ReturnType<typeof mintToken>>;
  try {
    minted = await mintToken(outcome.user.id, { name, scopes, expiresInDays });
  } catch (err) {
    await attempt.finishSuccess("token-refused");
    // «Право staff без второго фактора» и «больше токенов нельзя» — это
    // ответы правил кабинета, и они здесь те же.
    if (err instanceof TokenError) return fail(err.message, 403);
    throw err;
  }
  await attempt.finishSuccess("ok");
  return ok(
    {
      user: {
        id: outcome.user.id,
        username: outcome.user.username,
        role: outcome.user.role,
      },
      token: minted.token,
      tokenId: minted.id,
      scopes: minted.scopes,
      expiresAt: minted.expiresAt?.toISOString() ?? null,
    },
    201,
  );
}
