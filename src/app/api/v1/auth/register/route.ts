// POST /v1/auth/register — ТЗ §15, O-7.
//
// Регистрация без браузера. Правила — те же, что у формы (`registerSchema`):
// ник, email, пароль. В ответ приходит личный токен с правом `read` — тот
// же, что кабинет выдаёт кнопкой, и отзывается он тем же методом.
//
// Письмо с подтверждением почты регистрацию не отменяет: кабинет попросит
// подтвердить снова — так уже работает форма.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, ok, parseBody } from "@/lib/exchange/api";
import { prisma } from "@/lib/prisma";
import { hashPassword } from "@/lib/password";
import { registerSchema } from "@/lib/validation";
import { toLocale } from "@/lib/email-i18n";
import { issueEmailVerification, verificationLimitReached } from "@/lib/email-verification";
import { TokenError, mintToken } from "@/lib/api-tokens/token-service";

const bodySchema = registerSchema.extend({
  locale: z.string().max(10).optional(),
  /** Имя токена — чтобы в списке токенов было видно, кто его взял. */
  tokenName: z.string().trim().min(1).max(60).default("api"),
});

export async function POST(req: NextRequest) {
  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;
  const { username, email, password, tokenName } = parsed.data;
  const locale = toLocale(parsed.data.locale ?? "en");

  // Занятое имя и занятый email — не тайна: это и так видно в форме
  // регистрации, и молчание здесь ничего не защитит.
  if (await prisma.user.findUnique({ where: { username }, select: { id: true } })) {
    return fail("That nickname is taken", 409);
  }
  if (await prisma.user.findUnique({ where: { email }, select: { id: true } })) {
    return fail("That email is already in use", 409);
  }
  if (await verificationLimitReached(email)) {
    return fail("Too many verification emails for that address; try in an hour", 429);
  }

  const passwordHash = await hashPassword(password);
  const user = await prisma.user.create({
    data: { username, passwordHash, role: "USER", preferredLocale: locale },
    select: { id: true, username: true },
  });
  await issueEmailVerification(user.id, email, locale);

  try {
    const minted = await mintToken(user.id, { name: tokenName, scopes: ["read"] });
    return ok(
      {
        user: { id: user.id, username: user.username },
        // Секрет показывается один раз — как и в кабинете.
        token: minted.token,
        tokenId: minted.id,
        scopes: ["read"],
      },
      201,
    );
  } catch (err) {
    if (err instanceof TokenError) return fail(err.message, 400);
    throw err;
  }
}
