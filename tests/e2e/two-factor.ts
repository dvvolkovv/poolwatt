// §47 — помощник для e2e: сотруднику нужен второй фактор, иначе рабочие
// страницы его не пустят. Включается тем же кодом, что и в браузере, потому
// что подделывать строку в базе руками значило бы проверять не тот путь.

import { PrismaClient } from "@prisma/client";
import { STEP_SECONDS, codeAt, stepFor } from "../../src/lib/two-factor/totp";
import { beginEnrolment, confirmEnrolment } from "../../src/lib/two-factor/two-factor";

const prisma = new PrismaClient();

/** Включить второй фактор и вернуть секрет, которым считается код для входа. */
export async function enableTwoFactor(userId: string, account = "e2e"): Promise<string> {
  await prisma.twoFactorRecoveryCode.deleteMany({ where: { userId } });
  await prisma.userTwoFactor.deleteMany({ where: { userId } });
  const { secret } = await beginEnrolment(userId, account);
  // Подтверждаем кодом предыдущего шага: шаг подтверждения тратится, а вход
  // сразу после включения должен пройти по текущему коду.
  await confirmEnrolment(userId, codeAt(secret, stepFor(Date.now()) - 1));
  return secret;
}

export const currentCode = (secret: string): string =>
  codeAt(secret, stepFor(Date.now()));

/** Сколько секунд до следующего кода: отыгранный код живёт до конца шага. */
export const secondsToNextCode = (now = Date.now()): number =>
  STEP_SECONDS - Math.floor((now / 1000) % STEP_SECONDS);
