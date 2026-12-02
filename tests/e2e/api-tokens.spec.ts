// §15 «Авторизация: OAuth 2.0 для пользователей» — на живой сборке.
//
// Проверяется то, ради чего токен нужен: человек выпускает его у себя в
// кабинете, им отвечает метод, которому хватает прав, и не отвечает тот,
// которому не хватает; отзыв действует сразу.

import { test, expect, request as playwrightRequest } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { signInWithPassword } from "./login";

const prisma = new PrismaClient();

const USER = { username: "e2e_token_user", password: "Pass1234" };
const BASE = process.env.BASE_URL ?? "http://localhost:3000";

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  const hash = await bcrypt.hash(USER.password, 10);
  const user = await prisma.user.upsert({
    where: { username: USER.username },
    update: { passwordHash: hash },
    create: { username: USER.username, passwordHash: hash },
  });
  await prisma.userApiToken.deleteMany({ where: { userId: user.id } });
});

test.afterAll(async () => {
  const user = await prisma.user.findUnique({ where: { username: USER.username } });
  if (user) {
    await prisma.userApiToken.deleteMany({ where: { userId: user.id } });
    await prisma.wallet.deleteMany({ where: { ownerUserId: user.id } });
    await prisma.user.delete({ where: { id: user.id } });
  }
  await prisma.$disconnect();
});

test("токен выпускается в кабинете, им отвечает API, отзыв действует сразу", async ({
  page,
}) => {
  await signInWithPassword(page, USER);
  await page.goto("/en/me/settings/api-tokens");
  await expect(page.getByTestId("api-tokens")).toBeVisible();

  await page.fill('input[name="name"]', "e2e car");
  // «read» отмечено по умолчанию; этого хватит кошельку и не хватит заявке.
  await page.getByRole("button", { name: /create token/i }).click();

  const secret = await page.getByTestId("token-secret").innerText();
  expect(secret.trim()).toMatch(/^pwt_u_/);

  // Отдельный контекст запросов, без cookie: проверяется токен сам по себе,
  // а не сессия браузера, которая у `page.request` осталась бы.
  const api = await playwrightRequest.newContext({ baseURL: BASE });
  const mine = await api.get("/api/v1/wallets/me", {
    headers: { Authorization: `Bearer ${secret.trim()}` },
  });
  expect(mine.status()).toBe(200);

  // Права `trade` у токена нет — заявку им не поставить.
  const order = await api.post("/api/v1/orders", {
    headers: { Authorization: `Bearer ${secret.trim()}`, "Idempotency-Key": "e2e-token-1" },
    data: { zone: "SK", side: "BUY", type: "MARKET", amountKwh: 1 },
  });
  expect(order.status()).toBe(401);

  // Отзыв — и тот же вызов больше не проходит.
  await page.reload();
  await page.getByRole("button", { name: /revoke/i }).first().click();
  await expect(page.getByText(/revoked/i).first()).toBeVisible();

  const after = await api.get("/api/v1/wallets/me", {
    headers: { Authorization: `Bearer ${secret.trim()}` },
  });
  expect(after.status()).toBe(401);
  await api.dispose();
});
