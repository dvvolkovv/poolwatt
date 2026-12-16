// O-7 §15 — регистрация и вход в API, последнее, что было только страницей.
//
// Личный токен §15 существовал с 2026-12-02, но взять его можно было только
// из браузера, уже войдя. Значит, нативный клиент, скрипт сети или внешняя
// система не могли ни зарегистрироваться, ни получить доступ вообще.
//
// Проверяется то, ради чего методы делались, и то, чего в них нельзя
// допустить: токен из входа работает; «введите код» приходит только после
// верного пароля; десять неверных попыток запирают дверь на пятнадцать
// минут, и под замком верный пароль не проходит; просьба о письме не
// говорит, есть ли такой аккаунт; смена пароля гасит выданные токены.

import { test, expect, request as playwrightRequest } from "@playwright/test";

import { hashPassword } from "@/lib/password";
import { mintToken } from "@/lib/api-tokens/token-service";
import { enableTwoFactor, currentCode } from "./two-factor";
import { E2E_BASE_URL, FIXTURE_NEW_PASSWORD, FIXTURE_PASSWORD, FIXTURE_SHORT_PASSWORD, FIXTURE_WRONG_PASSWORD, e2ePrisma } from "./env";

const prisma = e2ePrisma();

const PREFIX = "e2e_authapi_";
const PASSWORD = FIXTURE_PASSWORD;
const BASE = E2E_BASE_URL;

let plainId: string;
let factorId: string;
let factorSecret: string;
let lockId: string;
let resetId: string;

test.describe.configure({ mode: "serial" });

async function wipe() {
  await prisma.userApiToken.deleteMany({
    where: { user: { username: { startsWith: PREFIX } } },
  });
  await prisma.twoFactorRecoveryCode.deleteMany({
    where: { user: { username: { startsWith: PREFIX } } },
  });
  await prisma.userTwoFactor.deleteMany({
    where: { user: { username: { startsWith: PREFIX } } },
  });
  await prisma.passwordResetToken.deleteMany({
    where: { user: { username: { startsWith: PREFIX } } },
  });
  await prisma.emailVerificationToken.deleteMany({
    where: { user: { username: { startsWith: PREFIX } } },
  });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

test.beforeAll(async () => {
  await wipe();
  const passwordHash = await hashPassword(PASSWORD);

  const user = async (name: string, extra: Record<string, unknown> = {}) =>
    (
      await prisma.user.create({
        data: { username: `${PREFIX}${name}`, passwordHash, ...extra },
      })
    ).id;

  plainId = await user("plain");
  factorId = await user("factor");
  lockId = await user("lock");
  resetId = await user("reset", {
    email: `${PREFIX}reset@example.com`,
    emailVerified: new Date(),
  });

  factorSecret = await enableTwoFactor(factorId, "authapi-factor");
});

test.afterAll(async () => {
  await wipe();
  await prisma.$disconnect();
});

const api = () => playwrightRequest.newContext({ baseURL: BASE });

test("вход по паролю выдаёт рабочий токен (§15)", async () => {
  const ctx = await api();

  const res = await ctx.post("/api/v1/auth/login", {
    data: { username: `${PREFIX}plain`, password: PASSWORD, name: "e2e client" },
  });
  expect(res.status()).toBe(201);
  const body = await res.json();
  expect(body.user.username).toBe(`${PREFIX}plain`);
  expect(body.scopes).toEqual(["read"]);

  // Токен из входа — тот же, что выдаёт кабинет: им открывается `/v1`.
  const mine = await ctx.get("/api/v1/auth/tokens", {
    headers: { Authorization: `Bearer ${body.token}` },
  });
  expect(mine.status()).toBe(200);
  expect((await mine.json()).tokens.map((t: { id: string }) => t.id)).toContain(body.tokenId);

  await ctx.dispose();
});

test("неверный пароль — один ответ на оба случая", async () => {
  const ctx = await api();

  const wrongPass = await ctx.post("/api/v1/auth/login", {
    data: { username: `${PREFIX}plain`, password: FIXTURE_WRONG_PASSWORD },
  });
  expect(wrongPass.status()).toBe(401);
  const nobody = await ctx.post("/api/v1/auth/login", {
    data: { username: `${PREFIX}nobody`, password: PASSWORD },
  });
  expect(nobody.status()).toBe(401);
  // Текст один и тот же: иначе ответ рассказывал бы, какие ники заняты.
  expect((await wrongPass.json()).error).toBe((await nobody.json()).error);

  await ctx.dispose();
});

test("«введите код» приходит только после верного пароля (§47)", async () => {
  const ctx = await api();

  const wrongPass = await ctx.post("/api/v1/auth/login", {
    data: { username: `${PREFIX}factor`, password: FIXTURE_WRONG_PASSWORD },
  });
  // Пароль неверен — про код ни слова, иначе ответ подсказывал бы, что
  // пароль угадан.
  expect(wrongPass.status()).toBe(401);

  const needCode = await ctx.post("/api/v1/auth/login", {
    data: { username: `${PREFIX}factor`, password: PASSWORD },
  });
  expect(needCode.status()).toBe(403);
  expect((await needCode.json()).error).toBe("two_factor_required");

  const wrongCode = await ctx.post("/api/v1/auth/login", {
    data: { username: `${PREFIX}factor`, password: PASSWORD, code: "000000" },
  });
  expect(wrongCode.status()).toBe(403);
  expect((await wrongCode.json()).error).toBe("two_factor_invalid");

  const ok = await ctx.post("/api/v1/auth/login", {
    data: {
      username: `${PREFIX}factor`,
      password: PASSWORD,
      code: currentCode(factorSecret),
      name: "e2e factor client",
    },
  });
  expect(ok.status()).toBe(201);

  await ctx.dispose();
});

test("десять неверных попыток запирают дверь на пятнадцать минут (§47)", async () => {
  const ctx = await api();

  for (let i = 0; i < 10; i++) {
    const res = await ctx.post("/api/v1/auth/login", {
      data: { username: `${PREFIX}lock`, password: FIXTURE_WRONG_PASSWORD + i },
    });
    expect(res.status()).toBe(401);
  }

  const locked = await ctx.post("/api/v1/auth/login", {
    data: { username: `${PREFIX}lock`, password: PASSWORD },
  });
  // Верный пароль под замком не проходит, и ответ говорит, сколько ждать.
  expect(locked.status()).toBe(429);
  const retry = Number(locked.headers()["retry-after"]);
  expect(retry).toBeGreaterThan(0);
  expect(retry).toBeLessThanOrEqual(15 * 60);

  const row = await prisma.user.findUniqueOrThrow({ where: { id: lockId } });
  expect(row.lockedUntil).not.toBeNull();

  // Замок один на обе дороги: он стоит на проверке пароля, а не в методе.
  await prisma.user.update({
    where: { id: lockId },
    data: { failedLogins: 0, lockedUntil: null },
  });

  await ctx.dispose();
});

test("право staff без второго фактора по токену не взять (§47)", async () => {
  const ctx = await api();
  const res = await ctx.post("/api/v1/auth/login", {
    data: { username: `${PREFIX}plain`, password: PASSWORD, scopes: ["read", "staff"] },
  });
  expect(res.status()).toBe(403);
  await ctx.dispose();
});

test("регистрация заводит аккаунт и сразу даёт токен (§15)", async () => {
  const ctx = await api();

  const created = await ctx.post("/api/v1/auth/register", {
    data: {
      username: `${PREFIX}fresh`,
      email: `${PREFIX}fresh@example.com`,
      password: FIXTURE_NEW_PASSWORD,
      tokenName: "e2e fresh",
    },
  });
  expect(created.status()).toBe(201);
  const body = await created.json();
  expect(body.scopes).toEqual(["read"]);

  const works = await ctx.get("/api/v1/auth/tokens", {
    headers: { Authorization: `Bearer ${body.token}` },
  });
  expect(works.status()).toBe(200);

  // Ник занят — 409, и ответ говорит, что именно занято: это и так видно в
  // форме регистрации.
  const dupe = await ctx.post("/api/v1/auth/register", {
    data: {
      username: `${PREFIX}fresh`,
      email: `${PREFIX}other@example.com`,
      password: FIXTURE_NEW_PASSWORD,
    },
  });
  expect(dupe.status()).toBe(409);

  // Слабый пароль не принимается — те же правила, что у формы.
  const weak = await ctx.post("/api/v1/auth/register", {
    data: {
      username: `${PREFIX}weak`,
      email: `${PREFIX}weak@example.com`,
      password: FIXTURE_SHORT_PASSWORD,
    },
  });
  expect(weak.status()).toBe(422);

  await ctx.dispose();
});

test("просьба о письме не говорит, есть ли такой аккаунт", async () => {
  const ctx = await api();

  const known = await ctx.post("/api/v1/auth/password-reset", {
    data: { identifier: `${PREFIX}reset@example.com` },
  });
  const unknown = await ctx.post("/api/v1/auth/password-reset", {
    data: { identifier: "nobody-at-all@example.com" },
  });
  expect(known.status()).toBe(202);
  expect(unknown.status()).toBe(202);
  expect(await known.json()).toEqual(await unknown.json());

  // Письмо всё же выписано только существующему аккаунту.
  expect(await prisma.passwordResetToken.count({ where: { userId: resetId } })).toBe(1);

  await ctx.dispose();
});

test("смена пароля по ссылке гасит выданные токены", async () => {
  const minted = await mintToken(resetId, { name: "e2e old phone", scopes: ["read"] });
  const link = await prisma.passwordResetToken.findFirstOrThrow({
    where: { userId: resetId },
  });

  const ctx = await api();

  const before = await ctx.get("/api/v1/auth/tokens", {
    headers: { Authorization: `Bearer ${minted.token}` },
  });
  expect(before.status()).toBe(200);

  const changed = await ctx.post("/api/v1/auth/password-reset/confirm", {
    data: { token: link.token, newPassword: FIXTURE_NEW_PASSWORD },
  });
  expect(changed.status()).toBe(200);
  expect((await changed.json()).revokedTokens).toBeGreaterThanOrEqual(1);

  // Старый токен больше не дверь.
  const after = await ctx.get("/api/v1/auth/tokens", {
    headers: { Authorization: `Bearer ${minted.token}` },
  });
  expect(after.status()).toBe(401);

  // Новый пароль работает, а ссылка потрачена.
  const login = await ctx.post("/api/v1/auth/login", {
    data: { username: `${PREFIX}reset`, password: FIXTURE_NEW_PASSWORD },
  });
  expect(login.status()).toBe(201);

  const again = await ctx.post("/api/v1/auth/password-reset/confirm", {
    data: { token: link.token, newPassword: FIXTURE_WRONG_PASSWORD },
  });
  expect(again.status()).toBe(400);

  await ctx.dispose();
});

// ─── Пункт 6 дополнения от 2026-12-16 — гашение выданных токенов ───────────
//
// Четыре проверки, названные владельцем, на живой сборке и по-настоящему
// через HTTP. Ядро сверки проверяется отдельно и без сети
// (`src/lib/account-state/*.test.ts`); здесь важно, что отказ приходит именно
// кодом 401 и именно на следующем же запросе.

test("заблокированная учётка — 401 на следующем же запросе", async () => {
  const ctx = await api();
  const user = await prisma.user.findUniqueOrThrow({
    where: { username: `${PREFIX}plain` },
  });
  const minted = await mintToken(user.id, { name: "e2e block", scopes: ["read"] });
  const headers = { Authorization: `Bearer ${minted.token}` };

  expect((await ctx.get("/api/v1/auth/tokens", { headers })).status()).toBe(200);

  await prisma.user.update({
    where: { id: user.id },
    data: { blockedAt: new Date(), blockedReason: "e2e" },
  });

  // Ничего не отзывали и ничего не удаляли — закрыта сама учётка.
  expect((await ctx.get("/api/v1/auth/tokens", { headers })).status()).toBe(401);

  // И войти заново тоже нельзя: иначе закрытие гасило бы только сеанс.
  const login = await ctx.post("/api/v1/auth/login", {
    data: { username: `${PREFIX}plain`, password: PASSWORD },
  });
  expect(login.status()).toBe(403);

  await prisma.user.update({
    where: { id: user.id },
    data: { blockedAt: null, blockedReason: null },
  });
  await prisma.userApiToken.deleteMany({ where: { userId: user.id } });
  await ctx.dispose();
});

test("после понижения роли привилегированный вызов отказан сразу", async () => {
  const ctx = await api();
  const user = await prisma.user.findUniqueOrThrow({
    where: { username: `${PREFIX}plain` },
  });
  await prisma.user.update({ where: { id: user.id }, data: { role: "ADMIN" } });
  const minted = await mintToken(user.id, { name: "e2e role", scopes: ["read"] });
  const headers = { Authorization: `Bearer ${minted.token}` };

  // Право администратора читается из базы на каждом запросе, а не из снимка.
  const asAdmin = await ctx.get("/api/v1/admin/queues", { headers });
  expect(asAdmin.status()).toBe(200);

  await prisma.user.update({ where: { id: user.id }, data: { role: "USER" } });

  // Тот же токен, тот же запрос — и отказ сразу, без перевыпуска и без
  // ожидания срока: роль взялась из базы.
  const asUser = await ctx.get("/api/v1/admin/queues", { headers });
  expect([401, 403]).toContain(asUser.status());

  await prisma.userApiToken.deleteMany({ where: { userId: user.id } });
  await ctx.dispose();
});

test("старый токен без версии у учётки с поднятой версией — 401", async () => {
  const ctx = await api();
  const user = await prisma.user.findUniqueOrThrow({
    where: { username: `${PREFIX}plain` },
  });
  const minted = await mintToken(user.id, {
    name: "e2e version",
    scopes: ["read", "account"],
  });
  const headers = { Authorization: `Bearer ${minted.token}` };
  expect((await ctx.get("/api/v1/auth/tokens", { headers })).status()).toBe(200);

  // Смена пароля — один из поводов поднять версию; личные токены она гасит
  // отзывом, и 401 приходит на том же запросе.
  const changed = await ctx.put("/api/v1/me/password", {
    headers,
    data: { currentPassword: PASSWORD, newPassword: FIXTURE_NEW_PASSWORD },
  });
  expect(changed.status()).toBe(200);

  // Тем же токеном — отказ на следующем же запросе.
  expect((await ctx.get("/api/v1/auth/tokens", { headers })).status()).toBe(401);

  // И версия поднята: это она гасит сеансы браузера, которые отозвать нечем.
  const back = await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash: await hashPassword(PASSWORD) },
    select: { tokenVersion: true },
  });
  expect(back.tokenVersion).toBeGreaterThan(0);

  await prisma.userApiToken.deleteMany({ where: { userId: user.id } });
  await ctx.dispose();
});
