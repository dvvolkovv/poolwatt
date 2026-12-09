// Смена пароля по ссылке из письма — ТЗ §15.
//
// До 2026-12-09 правило жило внутри серверного действия страницы, и метод
// `/v1` переспросить его было нечем.
//
// Здесь же принято решение, которого раньше не было ни у формы, ни у метода:
// смена пароля **гасит все живые токены** аккаунта. Пароль меняют, когда
// думают, что доступ есть у кого-то ещё, — оставить ему при этом выданный
// токен значит оставить дверь. И снимает замок §47: человек вернул себе
// аккаунт, ему не за что сидеть.

import { prisma } from "@/lib/prisma";
import { hashPassword } from "@/lib/password";
import { passwordSchema } from "@/lib/validation";

export class ResetError extends Error {}

export async function resetPasswordByToken(
  token: string,
  newPassword: string,
): Promise<{ userId: string; revokedTokens: number }> {
  const parsed = passwordSchema.safeParse(newPassword);
  if (!parsed.success) {
    throw new ResetError(parsed.error.issues[0]?.message ?? "Пароль не подходит");
  }

  const record = await prisma.passwordResetToken.findUnique({ where: { token } });
  // Нет, потрачена, просрочена — один ответ: подсказывать, какая именно
  // ссылка была, нечего.
  if (!record || record.usedAt || record.expiresAt.getTime() < Date.now()) {
    throw new ResetError("Ссылка устарела. Запросите новую.");
  }

  const passwordHash = await hashPassword(parsed.data);
  const revokedAt = new Date();

  const [, , revoked] = await prisma.$transaction([
    prisma.user.update({
      where: { id: record.userId },
      data: { passwordHash, failedLogins: 0, lockedUntil: null },
    }),
    prisma.passwordResetToken.update({
      where: { token },
      data: { usedAt: revokedAt },
    }),
    prisma.userApiToken.updateMany({
      where: { userId: record.userId, revokedAt: null },
      data: { revokedAt },
    }),
  ]);

  return { userId: record.userId, revokedTokens: revoked.count };
}
