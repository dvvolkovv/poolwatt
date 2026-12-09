// POST /v1/auth/password-reset — ТЗ §15, O-7.
//
// Просьба о письме со ссылкой на смену пароля. Ответ всегда один и тот же,
// что бы ни нашлось: по ответу метода нельзя узнать, есть ли такой аккаунт.
//
// Форма отвечает иначе («мы не знаем такого»), и это осознанная разница:
// там человек пришёл сам и ему надо помочь, а здесь спрашивает машина,
// которую можно попросить миллион раз.

import type { NextRequest } from "next/server";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { ok, parseBody } from "@/lib/exchange/api";
import { prisma } from "@/lib/prisma";
import { sendPasswordResetEmail } from "@/lib/resend";

const bodySchema = z.object({
  /** Ник или email — ищем по обоим, как и форма. */
  identifier: z.string().trim().min(1).max(254),
  locale: z.string().max(10).optional(),
});

/** Один и тот же ответ на всё: «если такой аккаунт есть, письмо ушло». */
const accepted = () => ok({ accepted: true }, 202);

export async function POST(req: NextRequest) {
  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;
  const identifier = parsed.data.identifier.toLowerCase();

  const user = await prisma.user.findFirst({
    where: { OR: [{ username: identifier }, { email: identifier }] },
    select: { id: true, email: true, emailVerified: true },
  });
  // Нет аккаунта, нет почты, почта не подтверждена — ответ тот же.
  if (!user?.email || !user.emailVerified) return accepted();

  // Тот же предел, что у формы: три письма в час на аккаунт.
  const recent = await prisma.passwordResetToken.count({
    where: { userId: user.id, createdAt: { gt: new Date(Date.now() - 60 * 60 * 1000) } },
  });
  if (recent >= 3) return accepted();

  const token = randomBytes(32).toString("hex");
  await prisma.passwordResetToken.create({
    data: { token, userId: user.id, expiresAt: new Date(Date.now() + 60 * 60 * 1000) },
  });

  try {
    await sendPasswordResetEmail(user.email, token, parsed.data.locale ?? "en");
  } catch (err) {
    // Почта чужая и бывает недоступной. Ответ не меняем: иначе он
    // рассказывал бы, что аккаунт существует.
    console.error("[auth] password reset mail failed:", err);
  }

  return accepted();
}
