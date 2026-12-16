// Смена пароля по ссылке из письма — ТЗ §15.
//
// До этого прогона правило жило внутри серверного действия страницы, и
// `POST /v1/auth/password-reset/confirm` переспросить его было нечем.
//
// Главное здесь — новое решение: смена пароля гасит живые токены. Пароль
// меняют, когда думают, что доступ есть у кого-то ещё; оставить при этом
// выданные токены значит оставить ему дверь.

import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import { hashPassword, verifyPassword } from "@/lib/password";
import { mintToken } from "@/lib/api-tokens/token-service";
import { ResetError, resetPasswordByToken } from "./password-reset";

const PREFIX = "test_pwreset_";
const OLD = "old-password-1";
const NEW = "new-password-2";

let userId: string;

async function wipe() {
  await prisma.userApiToken.deleteMany({
    where: { user: { username: { startsWith: PREFIX } } },
  });
  await prisma.passwordResetToken.deleteMany({
    where: { user: { username: { startsWith: PREFIX } } },
  });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

async function issueLink(overrides: { expiresAt?: Date; usedAt?: Date } = {}) {
  const token = `${PREFIX}${Math.random().toString(36).slice(2)}`;
  await prisma.passwordResetToken.create({
    data: {
      token,
      userId,
      expiresAt: overrides.expiresAt ?? new Date(Date.now() + 3600_000),
      usedAt: overrides.usedAt ?? null,
    },
  });
  return token;
}

beforeAll(async () => {
  await wipe();
  userId = (
    await prisma.user.create({
      data: { username: `${PREFIX}owner`, passwordHash: await hashPassword(OLD) },
    })
  ).id;
});

beforeEach(async () => {
  await prisma.userApiToken.deleteMany({ where: { userId } });
  await prisma.passwordResetToken.deleteMany({ where: { userId } });
  await prisma.user.update({
    where: { id: userId },
    data: { passwordHash: await hashPassword(OLD), failedLogins: 3, lockedUntil: new Date() },
  });
});

afterAll(async () => {
  await wipe();
  await prisma.$disconnect();
});

describe("resetPasswordByToken", () => {
  it("меняет пароль и тратит ссылку", async () => {
    const token = await issueLink();
    await resetPasswordByToken(token, NEW);

    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(await verifyPassword(NEW, user.passwordHash!)).toBe(true);
    expect(
      (await prisma.passwordResetToken.findUniqueOrThrow({ where: { token } })).usedAt,
    ).not.toBeNull();
  });

  it("гасит живые токены: пароль меняют, когда доступ у кого-то ещё", async () => {
    await mintToken(userId, { name: "phone", scopes: ["read"] });
    await mintToken(userId, { name: "script", scopes: ["read"] });

    const result = await resetPasswordByToken(await issueLink(), NEW);
    expect(result.revokedTokens).toBe(2);
    expect(await prisma.userApiToken.count({ where: { userId, revokedAt: null } })).toBe(0);
  });

  it("поднимает версию токенов: старый сеанс браузера гаснет тоже", async () => {
    const before = (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).tokenVersion;
    await resetPasswordByToken(await issueLink(), NEW);
    const after = (await prisma.user.findUniqueOrThrow({ where: { id: userId } })).tokenVersion;
    expect(after).toBe(before + 1);
  });

  it("снимает замок §47: человек вернул себе аккаунт", async () => {
    await resetPasswordByToken(await issueLink(), NEW);
    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(user.failedLogins).toBe(0);
    expect(user.lockedUntil).toBeNull();
  });

  it("истёкшая, потраченная и выдуманная ссылки не работают", async () => {
    const stale = await issueLink({ expiresAt: new Date(Date.now() - 1000) });
    await expect(resetPasswordByToken(stale, NEW)).rejects.toThrow(ResetError);

    const used = await issueLink({ usedAt: new Date() });
    await expect(resetPasswordByToken(used, NEW)).rejects.toThrow(ResetError);

    await expect(resetPasswordByToken("nope", NEW)).rejects.toThrow(ResetError);

    const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    expect(await verifyPassword(OLD, user.passwordHash!)).toBe(true);
  });

  it("слабый пароль не принимается", async () => {
    await expect(resetPasswordByToken(await issueLink(), "short")).rejects.toThrow(ResetError);
  });
});
