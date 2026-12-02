// §47 — пароль и второй фактор на входе.
//
// Проверка пароля вынесена из `src/lib/auth.ts` в отдельную функцию ровно
// затем, чтобы на неё можно было написать этот тест: внутри провайдера
// Auth.js её не вызвать ни из одного прогона.

import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import { hashPassword } from "@/lib/password";
import { codeAt, stepFor } from "./totp";
import { beginEnrolment, confirmEnrolment } from "./two-factor";
import { verifyCredentials } from "./credentials";

const PREFIX = "test_logincred_";
const PASSWORD = "correct horse battery";
let plainId: string;
let guardedId: string;
let secret: string;
let recoveryCodes: string[];

beforeAll(async () => {
  const hash = await hashPassword(PASSWORD);
  const plain = await prisma.user.create({
    data: { username: `${PREFIX}plain`, passwordHash: hash },
  });
  const guarded = await prisma.user.create({
    data: { username: `${PREFIX}guarded`, passwordHash: hash },
  });
  plainId = plain.id;
  guardedId = guarded.id;
});

beforeEach(async () => {
  await prisma.twoFactorRecoveryCode.deleteMany({ where: { userId: guardedId } });
  await prisma.userTwoFactor.deleteMany({ where: { userId: guardedId } });
  const started = await beginEnrolment(guardedId, "guarded@example.com");
  secret = started.secret;
  const confirmed = await confirmEnrolment(
    guardedId,
    codeAt(started.secret, stepFor(Date.now()) - 1),
  );
  recoveryCodes = confirmed.recoveryCodes;
});

afterAll(async () => {
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
});

describe("verifyCredentials", () => {
  it("пускает по паролю, когда второго фактора нет", async () => {
    const result = await verifyCredentials({
      username: `${PREFIX}plain`,
      password: PASSWORD,
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.user.id).toBe(plainId);
  });

  it("не пускает по неверному паролю", async () => {
    const result = await verifyCredentials({
      username: `${PREFIX}plain`,
      password: "wrong",
    });
    expect(result).toEqual({ ok: false, reason: "invalid" });
  });

  it("незнакомый ник — такой же отказ, без подсказки", async () => {
    const result = await verifyCredentials({
      username: `${PREFIX}nobody`,
      password: PASSWORD,
    });
    expect(result).toEqual({ ok: false, reason: "invalid" });
  });

  it("с включённым фактором просит код, а не пускает", async () => {
    const result = await verifyCredentials({
      username: `${PREFIX}guarded`,
      password: PASSWORD,
    });
    expect(result).toEqual({ ok: false, reason: "two_factor_required" });
  });

  // Код спрашивается только после верного пароля: иначе форма второго шага
  // сама рассказывала бы, что пароль угадан.
  it("с неверным паролем про код не заговаривает", async () => {
    const result = await verifyCredentials({
      username: `${PREFIX}guarded`,
      password: "wrong",
    });
    expect(result).toEqual({ ok: false, reason: "invalid" });
  });

  it("неверный код — отказ по коду, пароль остаётся верным", async () => {
    const result = await verifyCredentials({
      username: `${PREFIX}guarded`,
      password: PASSWORD,
      code: "000000",
    });
    expect(result).toEqual({ ok: false, reason: "two_factor_invalid" });
  });

  it("верный код из приложения пускает", async () => {
    const result = await verifyCredentials({
      username: `${PREFIX}guarded`,
      password: PASSWORD,
      code: codeAt(secret, stepFor(Date.now())),
    });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.user.id).toBe(guardedId);
  });

  it("код восстановления пускает тоже", async () => {
    const result = await verifyCredentials({
      username: `${PREFIX}guarded`,
      password: PASSWORD,
      code: recoveryCodes[0],
    });
    expect(result.ok).toBe(true);
  });

  it("один код не пускает дважды", async () => {
    const code = codeAt(secret, stepFor(Date.now()));
    expect((await verifyCredentials({ username: `${PREFIX}guarded`, password: PASSWORD, code })).ok).toBe(true);
    expect(
      await verifyCredentials({ username: `${PREFIX}guarded`, password: PASSWORD, code }),
    ).toEqual({ ok: false, reason: "two_factor_invalid" });
  });

  it("аккаунт без пароля (вход через Taler ID) по паролю не входит", async () => {
    const user = await prisma.user.create({
      data: { username: `${PREFIX}talerid` },
    });
    const result = await verifyCredentials({
      username: user.username,
      password: PASSWORD,
    });
    expect(result).toEqual({ ok: false, reason: "invalid" });
  });
});
