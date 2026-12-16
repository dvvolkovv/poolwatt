// O-7 §15 — настройки аккаунта в API: профиль, пароль, почта, предпочтения,
// доставка чеков §46, отвязка Taler ID и удаление аккаунта §10.
//
// Главное, что проверяется: право `account` отдельное, поэтому токен для
// чтения пароля не меняет; смена пароля гасит все живые токены, в том числе
// тот, которым пришли; и удаление требует своего ника.

import { test, expect, request as playwrightRequest } from "@playwright/test";

import { mintToken } from "@/lib/api-tokens/token-service";
import { hashPassword } from "@/lib/password";
import { E2E_BASE_URL, FIXTURE_NEW_PASSWORD, FIXTURE_PASSWORD, FIXTURE_WRONG_PASSWORD, e2ePrisma } from "./env";

const prisma = e2ePrisma();

const PREFIX = "e2e_accountapi_";
const PASSWORD = FIXTURE_PASSWORD;
const BASE = E2E_BASE_URL;

let readToken: string;
let accountToken: string;
let userId: string;

test.describe.configure({ mode: "serial" });

async function wipe() {
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

async function makeUser(name: string, password: string | null = PASSWORD) {
  return prisma.user.create({
    data: {
      username: `${PREFIX}${name}`,
      passwordHash: password ? await hashPassword(password) : null,
    },
  });
}

test.beforeAll(async () => {
  await wipe();
  const user = await makeUser("owner");
  userId = user.id;
  readToken = (await mintToken(userId, { name: "e2e read", scopes: ["read"] })).token;
  accountToken = (
    await mintToken(userId, { name: "e2e account", scopes: ["read", "account"] })
  ).token;
});

test.afterAll(async () => {
  await wipe();
  await prisma.$disconnect();
});

const api = () => playwrightRequest.newContext({ baseURL: BASE });
const asRead = () => ({ Authorization: `Bearer ${readToken}` });
const asAccount = () => ({ Authorization: `Bearer ${accountToken}` });

test("профиль читается токеном для чтения и правится только правом account", async () => {
  const ctx = await api();

  const view = await ctx.get("/api/v1/me/profile", { headers: asRead() });
  expect(view.status()).toBe(200);
  const profile = (await view.json()).profile;
  expect(profile.username).toBe(`${PREFIX}owner`);
  expect(profile.hasPassword).toBe(true);
  // Хеш пароля не часть профиля — его не отдают никому.
  expect(JSON.stringify(profile)).not.toMatch(/\$2[aby]\$/);

  const refused = await ctx.patch("/api/v1/me/profile", {
    headers: asRead(),
    data: { name: "Hacker" },
  });
  expect(refused.status()).toBe(401);

  const saved = await ctx.patch("/api/v1/me/profile", {
    headers: asAccount(),
    data: { name: "Anna Example", phone: "+421900111222", birthDay: 30, birthMonth: 4 },
  });
  expect(saved.status()).toBe(200);
  expect((await saved.json()).profile.name).toBe("Anna Example");

  // Телефон не в формате E.164 отказывает и ничего не стирает.
  const bad = await ctx.patch("/api/v1/me/profile", {
    headers: asAccount(),
    data: { phone: "0900 111 222" },
  });
  expect(bad.status()).toBe(400);

  // §42 — месяц без дня не записывается.
  const halfBirthday = await ctx.patch("/api/v1/me/profile", {
    headers: asAccount(),
    data: { birthDay: null },
  });
  expect(halfBirthday.status()).toBe(400);

  const cleared = await ctx.patch("/api/v1/me/profile", {
    headers: asAccount(),
    data: { name: null, phone: null },
  });
  expect((await cleared.json()).profile.name).toBeNull();

  await ctx.dispose();
});

test("язык §25, валюта и доставка чеков §46 сохраняются", async () => {
  const ctx = await api();

  const prefs = await ctx.patch("/api/v1/me/preferences", {
    headers: asRead(),
    data: { locale: "lt", currency: "EUR", theme: "dark" },
  });
  expect(prefs.status()).toBe(200);
  expect((await prefs.json()).preferences).toMatchObject({
    locale: "lt",
    currency: "EUR",
    theme: "dark",
  });

  const nonsense = await ctx.patch("/api/v1/me/preferences", {
    headers: asRead(),
    data: { currency: "XYZ" },
  });
  expect(nonsense.status()).toBe(422);

  const receipts = await ctx.patch("/api/v1/me/receipt-delivery", {
    headers: asRead(),
    data: { email: false, push: true },
  });
  expect((await receipts.json()).receiptDelivery).toEqual({ email: false, push: true });

  await ctx.dispose();
});

test("чужой адрес почты себе не записать", async () => {
  const ctx = await api();
  const neighbour = await makeUser("neighbour");
  await prisma.user.update({
    where: { id: neighbour.id },
    data: { email: `${PREFIX}taken@example.com` },
  });

  const taken = await ctx.put("/api/v1/me/email", {
    headers: asAccount(),
    data: { email: `${PREFIX}taken@example.com` },
  });
  expect(taken.status()).toBe(400);

  const notEmail = await ctx.put("/api/v1/me/email", {
    headers: asAccount(),
    data: { email: "not-an-email" },
  });
  expect(notEmail.status()).toBe(400);

  await ctx.dispose();
});

test("смена пароля гасит все живые токены, включая свой", async () => {
  const ctx = await api();
  const rotator = await makeUser("rotator");
  const own = (await mintToken(rotator.id, { name: "e2e own", scopes: ["read", "account"] }))
    .token;
  const other = (await mintToken(rotator.id, { name: "e2e other", scopes: ["read"] })).token;
  const headers = { Authorization: `Bearer ${own}` };

  const wrongCurrent = await ctx.put("/api/v1/me/password", {
    headers,
    data: { currentPassword: FIXTURE_WRONG_PASSWORD, newPassword: FIXTURE_NEW_PASSWORD },
  });
  expect(wrongCurrent.status()).toBe(400);

  const changed = await ctx.put("/api/v1/me/password", {
    headers,
    data: { currentPassword: PASSWORD, newPassword: FIXTURE_NEW_PASSWORD },
  });
  expect(changed.status()).toBe(200);
  expect((await changed.json()).revokedTokens).toBeGreaterThanOrEqual(2);

  // Оба токена мертвы: и тот, которым пришли, и соседний.
  expect((await ctx.get("/api/v1/me/profile", { headers })).status()).toBe(401);
  expect(
    (await ctx.get("/api/v1/me/profile", { headers: { Authorization: `Bearer ${other}` } }))
      .status(),
  ).toBe(401);

  // Новый пароль работает: вход выдаёт свежий токен.
  const login = await ctx.post("/api/v1/auth/login", {
    data: {
      username: `${PREFIX}rotator`,
      password: FIXTURE_NEW_PASSWORD,
      scopes: ["read"],
      name: "e2e after rotation",
    },
  });
  expect(login.status()).toBe(201);

  await ctx.dispose();
});

test("первый пароль ставится аккаунту Taler ID и не переписывает существующий", async () => {
  const ctx = await api();
  const fresh = await makeUser("talerid", null);
  const token = (await mintToken(fresh.id, { name: "e2e taler", scopes: ["account"] })).token;
  const headers = { Authorization: `Bearer ${token}` };

  const set = await ctx.put("/api/v1/me/password", {
    headers,
    data: { newPassword: FIXTURE_NEW_PASSWORD },
  });
  expect(set.status()).toBe(200);

  const again = await ctx.put("/api/v1/me/password", {
    headers: asAccount(),
    data: { newPassword: FIXTURE_NEW_PASSWORD },
  });
  expect(again.status()).toBe(400);

  await ctx.dispose();
});

test("аккаунт удаляется только своим ником", async () => {
  const ctx = await api();
  const goodbye = await makeUser("goodbye");
  const token = (await mintToken(goodbye.id, { name: "e2e bye", scopes: ["account"] })).token;
  const headers = { Authorization: `Bearer ${token}` };

  const wrong = await ctx.delete("/api/v1/me", {
    headers,
    data: { confirm: `${PREFIX}owner` },
  });
  expect(wrong.status()).toBe(400);
  expect(await prisma.user.findUnique({ where: { id: goodbye.id } })).not.toBeNull();

  const gone = await ctx.delete("/api/v1/me", {
    headers,
    data: { confirm: `${PREFIX}goodbye` },
  });
  expect(gone.status()).toBe(200);
  expect(await prisma.user.findUnique({ where: { id: goodbye.id } })).toBeNull();

  await ctx.dispose();
});

test("Taler ID не отвязывается, когда он единственная дорога внутрь", async () => {
  const ctx = await api();
  const linked = await makeUser("onlylink", null);
  await prisma.account.create({
    data: {
      userId: linked.id,
      type: "oidc",
      provider: "talerid",
      providerAccountId: `${PREFIX}onlylink`,
    },
  });
  const token = (await mintToken(linked.id, { name: "e2e link", scopes: ["account"] })).token;

  const refused = await ctx.delete("/api/v1/me/talerid", {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(refused.status()).toBe(400);
  expect(await prisma.account.count({ where: { userId: linked.id } })).toBe(1);

  await prisma.user.update({
    where: { id: linked.id },
    data: { passwordHash: await hashPassword(PASSWORD) },
  });
  const unlinked = await ctx.delete("/api/v1/me/talerid", {
    headers: { Authorization: `Bearer ${token}` },
  });
  expect(unlinked.status()).toBe(200);
  expect(await prisma.account.count({ where: { userId: linked.id } })).toBe(0);

  await ctx.dispose();
});
