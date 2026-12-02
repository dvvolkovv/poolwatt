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

/**
 * Код, который точно не отыгран — ТЗ §47, замечено 2026-12-02.
 *
 * Код живёт один шаг и срабатывает внутри него один раз: это и есть защита от
 * повтора. Три входа одной фикстуры внутри тридцати секунд (серийный файл с
 * тремя тестами) приводили ко второму входу с уже потраченным кодом, и
 * помощник входа спал до следующего шага — то есть до тридцати секунд, при
 * пределе теста в тридцать. Тест падал по времени, а не по сути.
 *
 * Ждать не нужно: проверка принимает соседний шаг (`DRIFT_STEPS`), поэтому
 * потраченный шаг просто пропускается. Внутри одного файла тесты идут в одном
 * процессе, и этот счётчик их видит.
 */
const spent = new Map<string, number>();

/** Запас проверки вперёд — `DRIFT_STEPS` в `totp.ts`. Дальше ждём часы. */
const FORWARD_STEPS = 1;

export async function freshCode(secret: string): Promise<string> {
  const current = stepFor(Date.now());
  const last = spent.get(secret);
  const step = last != null && last >= current ? last + 1 : current;
  // Четвёртый вход внутри одного шага ушёл бы за пределы запаса, и такой код
  // проверка не примет: тут уже без ожидания не обойтись.
  while (step > stepFor(Date.now()) + FORWARD_STEPS) {
    await new Promise((r) => setTimeout(r, 1000));
  }
  spent.set(secret, step);
  return codeAt(secret, step);
}

/** Сколько секунд до следующего кода: отыгранный код живёт до конца шага. */
export const secondsToNextCode = (now = Date.now()): number =>
  STEP_SECONDS - Math.floor((now / 1000) % STEP_SECONDS);
