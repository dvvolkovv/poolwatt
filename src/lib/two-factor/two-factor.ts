// §47 «вход с двухфакторной аутентификацией» — сам фактор как состояние.
//
// Включение в два шага нарочно: секрет рождается в момент, когда человек видит
// QR, и только верный код из приложения доказывает, что приложение секрет
// получило. Пока доказательства нет, строка в базе есть, а фактора нет —
// иначе ошибка при сканировании запирала бы человека снаружи.

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { open, seal } from "@/lib/crypto-box";
import { writeAudit } from "@/lib/exchange/audit";
import { generateSecret, otpauthUrl, verifyTotp } from "./totp";
import { writeAccessAudit } from "@/lib/audit/access-audit";

export class TwoFactorError extends Error {}

export const RECOVERY_CODE_COUNT = 10;
/** Алфавит кодов восстановления без 0/O и 1/I: их переписывают с экрана. */
const RECOVERY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function recoveryCode(): string {
  const bytes = randomBytes(10);
  const body = [...bytes].map((b) => RECOVERY_ALPHABET[b % 32]).join("");
  return `${body.slice(0, 5)}-${body.slice(5)}`;
}

/**
 * Код восстановления хешируется SHA-256, а не bcrypt.
 *
 * bcrypt защищает слабый человеческий пароль, который можно угадать; здесь
 * пятьдесят бит случайности, угадывать нечего, зато при входе пришлось бы
 * сравнивать по очереди десять bcrypt-хешей — две с половиной секунды на
 * каждую попытку входа.
 */
const hashRecovery = (code: string): string =>
  createHash("sha256").update(normaliseRecovery(code)).digest("hex");

const normaliseRecovery = (code: string): string =>
  code.trim().toUpperCase().replace(/[\s-]/g, "");

function sameHash(a: string, b: string): boolean {
  const left = Buffer.from(a, "hex");
  const right = Buffer.from(b, "hex");
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Начать включение: новый секрет и ссылка для приложения-аутентификатора. */
export async function beginEnrolment(
  userId: string,
  account: string,
): Promise<{ secret: string; otpauthUrl: string }> {
  const existing = await prisma.userTwoFactor.findUnique({ where: { userId } });
  if (existing?.confirmedAt) {
    throw new TwoFactorError("two factor is already on for this account");
  }

  const secret = generateSecret();
  const sealed = seal(secret);
  await prisma.userTwoFactor.upsert({
    where: { userId },
    create: { userId, secretEnc: sealed.ciphertext, secretIv: sealed.iv },
    // Повторный заход — это новый QR на экране: старый секрет больше не наш.
    update: {
      secretEnc: sealed.ciphertext,
      secretIv: sealed.iv,
      confirmedAt: null,
      lastStep: null,
    },
  });
  return { secret, otpauthUrl: otpauthUrl({ secret, account }) };
}

/** Секрет открытым текстом — только для показа при включении и для проверки. */
export async function readSecret(userId: string): Promise<string | null> {
  const row = await prisma.userTwoFactor.findUnique({ where: { userId } });
  return row ? open(row.secretEnc, row.secretIv) : null;
}

export async function hasTwoFactor(userId: string): Promise<boolean> {
  const row = await prisma.userTwoFactor.findUnique({
    where: { userId },
    select: { confirmedAt: true },
  });
  return row?.confirmedAt != null;
}

/**
 * Подтвердить включение кодом из приложения и выдать коды восстановления.
 *
 * Коды возвращаются один раз: дальше в базе только хеши, и «покажи ещё раз»
 * означает выпустить новые.
 */
export async function confirmEnrolment(
  userId: string,
  code: string,
  now: number = Date.now(),
): Promise<{ recoveryCodes: string[] }> {
  const row = await prisma.userTwoFactor.findUnique({ where: { userId } });
  if (!row) throw new TwoFactorError("two factor enrolment was not started");
  if (row.confirmedAt) throw new TwoFactorError("two factor is already on");

  const secret = open(row.secretEnc, row.secretIv);
  const step = verifyTotp(secret, code, { now });
  if (step == null) throw new TwoFactorError("that code does not match");

  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, recoveryCode);
  await prisma.$transaction(async (tx) => {
    await tx.userTwoFactor.update({
      where: { userId },
      data: { confirmedAt: new Date(now), lastStep: BigInt(step) },
    });
    await tx.twoFactorRecoveryCode.deleteMany({ where: { userId } });
    await tx.twoFactorRecoveryCode.createMany({
      data: codes.map((value) => ({ userId, codeHash: hashRecovery(value) })),
    });
    // ред. 7 §3 — с адресом; «до» и «после» по белому списку: секрета в них нет.
    await writeAccessAudit(tx, {
      by: { actor: userId },
      action: "two_factor.enabled",
      entity: "UserTwoFactor",
      entityId: userId,
      before: { confirmedAt: null },
      after: { confirmedAt: new Date(now) },
      details: { recoveryCodes: RECOVERY_CODE_COUNT },
    });
  });
  return { recoveryCodes: codes };
}

/**
 * Код из приложения или код восстановления. Принятый шаг запоминается, поэтому
 * один и тот же код не проходит дважды в свои тридцать секунд.
 */
export async function verifySecondFactor(
  userId: string,
  code: string,
  now: number = Date.now(),
): Promise<boolean> {
  const row = await prisma.userTwoFactor.findUnique({ where: { userId } });
  if (!row?.confirmedAt) return false;

  if (/^\d{6}$/.test(code.trim())) {
    const secret = open(row.secretEnc, row.secretIv);
    const step = verifyTotp(secret, code.trim(), {
      now,
      lastStep: row.lastStep == null ? null : Number(row.lastStep),
    });
    if (step == null) return false;
    await prisma.userTwoFactor.update({
      where: { userId },
      data: { lastStep: BigInt(step) },
    });
    return true;
  }

  const wanted = hashRecovery(code);
  const candidates = await prisma.twoFactorRecoveryCode.findMany({
    where: { userId, usedAt: null },
  });
  const match = candidates.find((candidate) => sameHash(candidate.codeHash, wanted));
  if (!match) return false;
  // Условие `usedAt: null` в самом обновлении: два одновременных входа одним
  // кодом дают одну победу, а не две.
  const spent = await prisma.twoFactorRecoveryCode.updateMany({
    where: { id: match.id, usedAt: null },
    data: { usedAt: new Date(now) },
  });
  if (spent.count === 0) return false;
  await writeAudit(prisma, {
    actor: userId,
    entity: "UserTwoFactor",
    entityId: userId,
    action: "two_factor.recovery_used",
    after: { left: candidates.length - 1 },
  });
  return true;
}

/** Сколько кодов восстановления ещё не потрачено. */
export async function recoveryCodesLeft(userId: string): Promise<number> {
  return prisma.twoFactorRecoveryCode.count({ where: { userId, usedAt: null } });
}

export async function issueRecoveryCodes(userId: string): Promise<string[]> {
  if (!(await hasTwoFactor(userId))) {
    throw new TwoFactorError("two factor is not on for this account");
  }
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, recoveryCode);
  await prisma.$transaction(async (tx) => {
    await tx.twoFactorRecoveryCode.deleteMany({ where: { userId } });
    await tx.twoFactorRecoveryCode.createMany({
      data: codes.map((value) => ({ userId, codeHash: hashRecovery(value) })),
    });
    await writeAudit(tx, {
      actor: userId,
      entity: "UserTwoFactor",
      entityId: userId,
      action: "two_factor.recovery_reissued",
    });
  });
  return codes;
}

export async function disableTwoFactor(userId: string): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const deleted = await tx.userTwoFactor.deleteMany({ where: { userId } });
    await tx.twoFactorRecoveryCode.deleteMany({ where: { userId } });
    if (deleted.count > 0) {
      await writeAccessAudit(tx, {
        by: { actor: userId },
        action: "two_factor.disabled",
        entity: "UserTwoFactor",
        entityId: userId,
      });
    }
  });
}
