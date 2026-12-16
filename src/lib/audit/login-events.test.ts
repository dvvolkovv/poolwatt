// Журнал входов — ред. 7 §1. Каждый исход пишет свою строку; пароль и код в
// строку не попадают; строка вида пароля в поле ника пишется как «<не ник>».
//
// Интеграционные случаи ходят в репетиционную базу (см. CLAUDE.md, «Known
// gotchas»): вход по паролю зовёт `signInWithPassword` — ту же функцию, что
// форма браузера и `POST /v1/auth/login`.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { hashPassword } from "@/lib/password";
import { signInWithPassword } from "@/lib/two-factor/sign-in";
import { beginEnrolment, confirmEnrolment } from "@/lib/two-factor/two-factor";
import { codeAt, stepFor } from "@/lib/two-factor/totp";
import { refreshSessionToken } from "@/lib/account-state/session-token";
import { blockUser, unblockUser } from "@/lib/account-state/account-state";
import { MAX_FAILED_LOGINS } from "@/lib/two-factor/credentials";
import { describeTypedLogin, loginEventRow, NOT_A_LOGIN, purgeLoginEvents } from "./login-events";

const PREFIX = "logev_";
const PASSWORD = "Correct1horse";
const BY = { actor: "test", ip: null };
const UA = "Mozilla/5.0 (test)";

const headers = (ip = "203.0.113.57") =>
  new Headers({ "x-forwarded-for": `10.9.9.9, ${ip}`, "user-agent": UA });

let plainId: string;
let factorId: string;
let factorSecret: string;
const started = new Date();

async function lastEvent(where: { userId?: string | null; login?: string }) {
  return prisma.loginEvent.findFirst({ where: { ...where, at: { gte: started } }, orderBy: { at: "desc" } });
}

async function cleanup() {
  const users = await prisma.user.findMany({ where: { username: { startsWith: PREFIX } }, select: { id: true } });
  const ids = users.map((u) => u.id);
  await prisma.loginEvent.deleteMany({ where: { OR: [{ userId: { in: ids } }, { login: { startsWith: PREFIX } }] } });
  await prisma.auditLog.deleteMany({ where: { entityId: { in: ids } } });
  await prisma.twoFactorRecoveryCode.deleteMany({ where: { userId: { in: ids } } });
  await prisma.userTwoFactor.deleteMany({ where: { userId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
}

beforeAll(async () => {
  await cleanup();
  const passwordHash = await hashPassword(PASSWORD);
  plainId = (await prisma.user.create({ data: { username: `${PREFIX}plain`, passwordHash } })).id;
  factorId = (await prisma.user.create({ data: { username: `${PREFIX}factor`, passwordHash } })).id;
  const enrolment = await beginEnrolment(factorId, "factor@example.com");
  factorSecret = enrolment.secret;
  // Шаг назад, как в `credentials.test.ts`: текущий шаг остаётся непотраченным.
  await confirmEnrolment(factorId, codeAt(factorSecret, stepFor(Date.now()) - 1));
});

afterAll(cleanup);

describe("строка журнала", () => {
  it("ник по правилу пишется целиком, когда учётки нет", () => {
    expect(describeTypedLogin("Some_Nick")).toEqual({ login: "some_nick", loginLength: null, loginPrefix: null });
  });

  it("строка вида пароля в поле ника пишется как «<не ник>», длина и три знака", () => {
    expect(describeTypedLogin("Tr0ub4dor&3!")).toEqual({ login: NOT_A_LOGIN, loginLength: 12, loginPrefix: "Tr0" });
    expect(describeTypedLogin("пароль 123")).toEqual({ login: NOT_A_LOGIN, loginLength: 10, loginPrefix: "пар" });
  });

  it("известная учётка пишется id, а не введённой строкой", () => {
    const row = loginEventRow({ method: "password", outcome: "ok", userId: "u1", typedLogin: "x", ip: null, userAgent: null });
    expect(row).toMatchObject({ userId: "u1", login: null, loginLength: null, loginPrefix: null });
  });

  it("у строки нет поля, куда мог бы попасть пароль или код", () => {
    const row = loginEventRow({
      method: "v1",
      outcome: "wrong-password",
      userId: null,
      typedLogin: "nobody_here",
      ip: "203.0.113.1",
      userAgent: UA,
    });
    expect(Object.keys(row).sort()).toEqual(
      ["ip", "login", "loginLength", "loginPrefix", "method", "outcome", "userAgent", "userId"].sort(),
    );
  });
});

describe("каждый исход — своя строка", () => {
  it("ok — и учётке проставлены lastLoginAt и lastLoginIp", async () => {
    const result = await signInWithPassword({ username: `${PREFIX}plain`, password: PASSWORD }, { method: "password", headers: headers() });
    expect(result.ok).toBe(true);
    const event = await lastEvent({ userId: plainId });
    expect(event).toMatchObject({ method: "password", outcome: "ok", ip: "203.0.113.57", userAgent: UA });
    const user = await prisma.user.findUniqueOrThrow({ where: { id: plainId } });
    expect(user.lastLoginIp).toBe("203.0.113.57");
    expect(user.lastLoginAt?.getTime()).toBe(event!.at.getTime());
  });

  it("wrong-password — без пароля в строке", async () => {
    const wrong = "Wrong-Secret-42";
    await signInWithPassword({ username: `${PREFIX}plain`, password: wrong }, { method: "v1", headers: headers() });
    const event = await lastEvent({ userId: plainId });
    expect(event).toMatchObject({ method: "v1", outcome: "wrong-password" });
    expect(JSON.stringify(event)).not.toContain(wrong);
    expect(JSON.stringify(event)).not.toContain(PASSWORD);
  });

  it("no-account — ник по правилу целиком", async () => {
    await signInWithPassword({ username: `${PREFIX}ghost`, password: "x" }, { method: "password", headers: headers() });
    expect(await lastEvent({ login: `${PREFIX}ghost` })).toMatchObject({ outcome: "no-account", userId: null });
  });

  it("no-account — пароль в поле ника пишется «<не ник>»", async () => {
    const typed = `${PREFIX}Pa$$w0rd!`;
    await signInWithPassword({ username: typed, password: "x" }, { method: "password", headers: headers("198.51.100.77") });
    const event = await prisma.loginEvent.findFirst({
      where: { ip: "198.51.100.77", at: { gte: started } },
      orderBy: { at: "desc" },
    });
    expect(event).toMatchObject({ outcome: "no-account", login: NOT_A_LOGIN, loginLength: Array.from(typed).length, loginPrefix: "log" });
    expect(JSON.stringify(event)).not.toContain("Pa$$w0rd");
  });

  it("two-factor-required и two-factor-invalid — без кода в строке", async () => {
    await signInWithPassword({ username: `${PREFIX}factor`, password: PASSWORD, code: "" }, { method: "password", headers: headers() });
    expect(await lastEvent({ userId: factorId })).toMatchObject({ outcome: "two-factor-required" });

    await signInWithPassword({ username: `${PREFIX}factor`, password: PASSWORD, code: "000001" }, { method: "v1", headers: headers() });
    const event = await lastEvent({ userId: factorId });
    expect(event).toMatchObject({ outcome: "two-factor-invalid" });
    expect(JSON.stringify(event)).not.toContain("000001");
  });

  it("blocked", async () => {
    await blockUser(plainId, "проверка журнала", BY);
    await signInWithPassword({ username: `${PREFIX}plain`, password: PASSWORD }, { method: "password", headers: headers() });
    expect(await lastEvent({ userId: plainId })).toMatchObject({ outcome: "blocked" });
    await unblockUser(plainId, BY);
  });

  it("locked", async () => {
    for (let i = 0; i < MAX_FAILED_LOGINS; i++) {
      await signInWithPassword({ username: `${PREFIX}plain`, password: "nope" }, { method: "v1", headers: headers() });
    }
    await signInWithPassword({ username: `${PREFIX}plain`, password: PASSWORD }, { method: "v1", headers: headers() });
    expect(await lastEvent({ userId: plainId })).toMatchObject({ outcome: "locked" });
    await prisma.user.update({ where: { id: plainId }, data: { lockedUntil: null, failedLogins: 0 } });
  });

  it("отказ в сверке сеанса — session-refused-<причина>, удачная сверка не пишется", async () => {
    const user = await prisma.user.findUniqueOrThrow({ where: { id: plainId } });
    const token = { sub: plainId, userId: plainId, username: user.username, role: user.role, hasEmail: false, tokenVersion: user.tokenVersion };

    const before = await prisma.loginEvent.count({ where: { userId: plainId } });
    expect(await refreshSessionToken(token)).not.toBeNull();
    expect(await prisma.loginEvent.count({ where: { userId: plainId } })).toBe(before);

    expect(await refreshSessionToken({ ...token, tokenVersion: user.tokenVersion + 7 })).toBeNull();
    expect(await lastEvent({ userId: plainId })).toMatchObject({ method: "session", outcome: "session-refused-stale-token" });

    await blockUser(plainId, "проверка сверки", BY);
    expect(await refreshSessionToken(token)).toBeNull();
    expect(await lastEvent({ userId: plainId })).toMatchObject({ outcome: "session-refused-blocked" });
    await unblockUser(plainId, BY);

    expect(await refreshSessionToken({ ...token, sub: "nobody", userId: "nobody", username: `${PREFIX}gone` })).toBeNull();
    expect(await lastEvent({ login: `${PREFIX}gone` })).toMatchObject({ outcome: "session-refused-no-account", userId: null });
  });
});

describe("уборка", () => {
  it("убирает только строки старше 180 дней", async () => {
    const old = await prisma.loginEvent.create({
      data: { method: "password", outcome: "no-account", login: `${PREFIX}old`, at: new Date(Date.now() - 181 * 86_400_000) },
    });
    const fresh = await prisma.loginEvent.create({
      data: { method: "password", outcome: "no-account", login: `${PREFIX}fresh`, at: new Date(Date.now() - 179 * 86_400_000) },
    });
    await purgeLoginEvents();
    expect(await prisma.loginEvent.findUnique({ where: { id: old.id } })).toBeNull();
    expect(await prisma.loginEvent.findUnique({ where: { id: fresh.id } })).not.toBeNull();
  });
});
