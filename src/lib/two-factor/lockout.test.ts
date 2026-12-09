// Замок на двери пароля — ТЗ §47.
//
// Через `verifyCredentials` ходят и браузер, и `POST /v1/auth/login`, поэтому
// счёт неверных попыток живёт здесь, а не в методе: иначе ограничение
// защищало бы одну дорогу и не защищало другую.
//
// Проверяется главное: порог, сброс удачным входом, то что неверный код §47
// тоже считается попыткой, и то что под замком ответ не зависит от того,
// верен ли пароль.

import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import { hashPassword } from "@/lib/password";
import { beginEnrolment, confirmEnrolment } from "@/lib/two-factor/two-factor";
import { codeAt, stepFor } from "@/lib/two-factor/totp";
import { MAX_FAILED_LOGINS, verifyCredentials } from "./credentials";

const PREFIX = "test_lockout_";
const PASSWORD = "correct-horse-7";

let plainId: string;
let factorId: string;
let factorSecret: string;

async function wipe() {
  await prisma.twoFactorRecoveryCode.deleteMany({
    where: { user: { username: { startsWith: PREFIX } } },
  });
  await prisma.userTwoFactor.deleteMany({
    where: { user: { username: { startsWith: PREFIX } } },
  });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

beforeAll(async () => {
  await wipe();
  const passwordHash = await hashPassword(PASSWORD);

  plainId = (
    await prisma.user.create({ data: { username: `${PREFIX}plain`, passwordHash } })
  ).id;
  factorId = (
    await prisma.user.create({ data: { username: `${PREFIX}factor`, passwordHash } })
  ).id;
  // Фактор включается тем же кодом, что и в браузере: подделывать строку в
  // базе руками значило бы проверять не тот путь.
  const { secret } = await beginEnrolment(factorId, "lockout-test");
  await confirmEnrolment(factorId, codeAt(secret, stepFor(Date.now()) - 1));
  factorSecret = secret;
});

beforeEach(async () => {
  await prisma.user.updateMany({
    where: { username: { startsWith: PREFIX } },
    data: { failedLogins: 0, lockedUntil: null },
  });
});

afterAll(async () => {
  await wipe();
  await prisma.$disconnect();
});

const login = (username: string, password: string, code?: string) =>
  verifyCredentials({ username, password, ...(code ? { code } : {}) });

describe("счёт неверных попыток", () => {
  it("неверный пароль считается, верный — сбрасывает", async () => {
    await login(`${PREFIX}plain`, "wrong-pass-1");
    await login(`${PREFIX}plain`, "wrong-pass-1");
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: plainId } })).failedLogins,
    ).toBe(2);

    const ok = await login(`${PREFIX}plain`, PASSWORD);
    expect(ok.ok).toBe(true);
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: plainId } })).failedLogins,
    ).toBe(0);
  });

  it("на пороге дверь запирается, и под замком ответ один и тот же", async () => {
    for (let i = 0; i < MAX_FAILED_LOGINS; i++) {
      await login(`${PREFIX}plain`, "wrong-pass-1");
    }
    const row = await prisma.user.findUniqueOrThrow({ where: { id: plainId } });
    expect(row.lockedUntil).not.toBeNull();
    expect(row.lockedUntil!.getTime()).toBeGreaterThan(Date.now());

    // Верный пароль под замком не проходит — иначе замок сам подсказывал бы,
    // что пароль угадан.
    const withRight = await login(`${PREFIX}plain`, PASSWORD);
    expect(withRight).toEqual({ ok: false, reason: "locked" });
    const withWrong = await login(`${PREFIX}plain`, "wrong-pass-1");
    expect(withWrong).toEqual({ ok: false, reason: "locked" });
  });

  it("истёкший замок открывается сам", async () => {
    await prisma.user.update({
      where: { id: plainId },
      data: { failedLogins: MAX_FAILED_LOGINS, lockedUntil: new Date(Date.now() - 1000) },
    });
    const ok = await login(`${PREFIX}plain`, PASSWORD);
    expect(ok.ok).toBe(true);
  });

  it("неверный код §47 считается попыткой — иначе его подберут за вечер", async () => {
    const before = (await prisma.user.findUniqueOrThrow({ where: { id: factorId } }))
      .failedLogins;
    const refused = await login(`${PREFIX}factor`, PASSWORD, "000000");
    expect(refused).toEqual({ ok: false, reason: "two_factor_invalid" });
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: factorId } })).failedLogins,
    ).toBe(before + 1);
  });

  it("«введите код» попыткой не считается: пароль-то верен", async () => {
    const asked = await login(`${PREFIX}factor`, PASSWORD);
    expect(asked).toEqual({ ok: false, reason: "two_factor_required" });
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: factorId } })).failedLogins,
    ).toBe(0);
  });

  it("верный код сбрасывает счёт", async () => {
    await login(`${PREFIX}factor`, "wrong-pass-1");
    const code = codeAt(factorSecret, stepFor(Date.now()));
    const ok = await login(`${PREFIX}factor`, PASSWORD, code);
    expect(ok.ok).toBe(true);
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: factorId } })).failedLogins,
    ).toBe(0);
  });

  it("неизвестный ник не создаёт записи и не падает", async () => {
    const refused = await login(`${PREFIX}nobody`, PASSWORD);
    expect(refused).toEqual({ ok: false, reason: "invalid" });
  });
});
