// Вход по нику, паролю и — если он включён — второму фактору §47.
//
// Живёт отдельно от `src/lib/auth.ts` по двум причинам: внутри провайдера
// Auth.js эту проверку не вызвать из теста, и у отказа здесь есть причина, а
// у `authorize()` — только null. Причина нужна форме: «введите код» и
// «неверный ник или пароль» — разные вещи, и путать их значит либо просить
// код у того, кто ошибся паролем, либо не просить его вовсе.

import { prisma } from "@/lib/prisma";
import { verifyPassword } from "@/lib/password";
import { loginSchema } from "@/lib/validation";
import { verifySecondFactor } from "./two-factor";

export type CredentialsRefusal =
  | "invalid"
  | "two_factor_required"
  | "two_factor_invalid"
  | "locked"
  /** Учётка закрыта администратором — пункт 6 дополнения от 2026-12-16. */
  | "blocked";

/**
 * §47 — замок на двери пароля.
 *
 * Десять попыток подряд, потом пятнадцать минут тишины. Счёт живёт у
 * человека, а не у метода, потому что через эту функцию ходят и браузер, и
 * `POST /v1/auth/login`: счёт в методе защищал бы одну дорогу и не защищал
 * другую.
 *
 * Ограничения по адресу звонящего здесь нет сознательно: за nginx все адреса
 * — это адрес nginx, пока он не настроен передавать настоящий, а защита, в
 * которую верят напрасно, хуже отсутствующей.
 */
export const MAX_FAILED_LOGINS = 10;
export const LOCK_MINUTES = 15;

export type CredentialsOutcome =
  | {
      ok: true;
      user: { id: string; username: string; role: "USER" | "ADMIN"; hasEmail: boolean; name: string };
    }
  | { ok: false; reason: CredentialsRefusal };

/** Сколько секунд осталось сидеть под замком, или 0, если он снят. */
export async function lockSecondsLeft(username: string): Promise<number> {
  const user = await prisma.user.findUnique({
    where: { username },
    select: { lockedUntil: true },
  });
  const left = (user?.lockedUntil?.getTime() ?? 0) - Date.now();
  return left > 0 ? Math.ceil(left / 1000) : 0;
}

async function countFailure(userId: string, failedLogins: number): Promise<void> {
  const next = failedLogins + 1;
  await prisma.user.update({
    where: { id: userId },
    data:
      next >= MAX_FAILED_LOGINS
        ? // Счётчик обнуляется вместе с запиранием: после отсидки у человека
          // снова полный набор попыток, а не одна.
          { failedLogins: 0, lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60_000) }
        : { failedLogins: next },
  });
}

export async function verifyCredentials(raw: unknown): Promise<CredentialsOutcome> {
  const parsed = loginSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, reason: "invalid" };
  const { username, password } = parsed.data;
  const code = typeof (raw as { code?: unknown }).code === "string"
    ? ((raw as { code: string }).code).trim()
    : "";

  const user = await prisma.user.findUnique({ where: { username } });
  // Нет хеша — аккаунт входит только через Taler ID.
  if (!user?.passwordHash) return { ok: false, reason: "invalid" };

  // Под замком ответ один и тот же, верен пароль или нет: иначе замок сам
  // подсказывал бы, что пароль угадан.
  if (user.lockedUntil && user.lockedUntil.getTime() > Date.now()) {
    return { ok: false, reason: "locked" };
  }

  if (!(await verifyPassword(password, user.passwordHash))) {
    await countFailure(user.id, user.failedLogins);
    return { ok: false, reason: "invalid" };
  }

  // Закрытая учётка не входит ни браузером, ни `POST /v1/auth/login`: иначе
  // закрытие значило бы только «новый JWT не выдадут», а токен `/v1` выдали бы
  // как ни в чём не бывало. Отказ — после верного пароля, а не до него: до
  // него он рассказывал бы случайному человеку, что такой ник есть.
  if (user.blockedAt) return { ok: false, reason: "blocked" };

  const factor = await prisma.userTwoFactor.findUnique({
    where: { userId: user.id },
    select: { confirmedAt: true },
  });
  if (factor?.confirmedAt) {
    // «Введите код» попыткой не считается: пароль верен, человек просто ещё
    // не открыл приложение.
    if (code === "") return { ok: false, reason: "two_factor_required" };
    if (!(await verifySecondFactor(user.id, code))) {
      // А вот неверный код считается: шесть цифр подбираются за вечер.
      await countFailure(user.id, user.failedLogins);
      return { ok: false, reason: "two_factor_invalid" };
    }
  }

  // Удачный вход снимает всё: и счёт, и истёкший замок.
  if (user.failedLogins !== 0 || user.lockedUntil) {
    await prisma.user.update({
      where: { id: user.id },
      data: { failedLogins: 0, lockedUntil: null },
    });
  }

  return {
    ok: true,
    user: {
      id: user.id,
      username: user.username,
      role: user.role,
      hasEmail: user.email != null,
      name: user.name ?? user.username,
    },
  };
}
