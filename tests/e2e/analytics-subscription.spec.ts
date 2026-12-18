// Этап 5, часть «в»: продукт аналитики по подписке — глазами тех, кто им
// пользуется. Витрина без входа не показывает тарифы, заявка доходит до
// оператора, решение оператора видно заявителю, а API без ключа не отдаёт
// ничего.
//
// Покупки в сценарии нет намеренно: гейт `analyticsBillingOpen` закрыт, и
// доступ выдаёт оператор по заявке.

import { test, expect } from "@playwright/test";
import bcrypt from "bcryptjs";

import { FIXTURE_PASSWORD, e2ePrisma } from "./env";
import { signInWithPassword } from "./login";

const prisma = e2ePrisma();

const BUYER = { username: "e2e_an_buyer", password: FIXTURE_PASSWORD };
const OPERATOR = { username: "e2e_an_operator", password: FIXTURE_PASSWORD };

test.describe.configure({ mode: "serial" });

async function cleanup() {
  const users = await prisma.user.findMany({
    where: { username: { in: [BUYER.username, OPERATOR.username] } },
    select: { id: true },
  });
  const userIds = users.map((u) => u.id);
  if (userIds.length > 0) {
    const subs = await prisma.analyticsSubscription.findMany({
      where: { userId: { in: userIds } },
      select: { id: true },
    });
    await prisma.analyticsUsage.deleteMany({
      where: { subscriptionId: { in: subs.map((s) => s.id) } },
    });
    await prisma.analyticsSubscription.deleteMany({ where: { userId: { in: userIds } } });
  }
  await prisma.user.deleteMany({
    where: { username: { in: [BUYER.username, OPERATOR.username] } },
  });
}

test.beforeAll(async () => {
  await cleanup();
  const hash = await bcrypt.hash(FIXTURE_PASSWORD, 10);
  await prisma.user.create({
    data: { username: BUYER.username, passwordHash: hash, role: "USER" },
  });
  await prisma.user.create({
    data: { username: OPERATOR.username, passwordHash: hash, role: "ADMIN" },
  });
});

test.afterAll(async () => {
  await cleanup();
  await prisma.$disconnect();
});

test("гостю витрина не открывается, а уводит на вход", async ({ request }) => {
  const response = await request.get("/en/me/analytics", { maxRedirects: 0 });
  expect([307, 308]).toContain(response.status());
});

test("API аналитики без ключа ничего не отдаёт", async ({ request }) => {
  const response = await request.get("/api/v1/analytics/energy?days=30");
  expect(response.status()).toBe(401);
});

test("заявка доходит до оператора, решение возвращается заявителю", async ({
  page,
}) => {
  // 1. Заявитель видит тарифы и подаёт заявку.
  await signInWithPassword(page, BUYER);
  await page.goto("/en/me/analytics");
  await expect(page.getByTestId("analytics-plans")).toBeVisible();

  await page.selectOption('select[name="plan"]', "pro");
  await page.fill('textarea[name="note"]', "e2e: data centre in Kosice");
  await page.locator('form:has(select[name="plan"]) button[type="submit"]').click();
  await expect(page.getByTestId("analytics-pending")).toBeVisible();

  // 2. Оператор видит заявку в своей очереди и выдаёт доступ.
  await signInWithPassword(page, OPERATOR);
  await page.goto("/en/admin/analytics");
  const row = page.getByTestId(`analytics-row-${BUYER.username}`);
  await expect(row).toBeVisible();
  await expect(row).toContainText("e2e: data centre in Kosice");
  await page.getByTestId(`analytics-approve-${BUYER.username}`).click();
  await expect(page.getByTestId(`analytics-approve-${BUYER.username}`)).toHaveCount(0);

  // 3. Решение оператора записано в журнал администраторов.
  const logged = await prisma.adminAuditLog.count({
    where: { action: "analytics.subscription.decided" },
  });
  expect(logged).toBeGreaterThan(0);

  // 4. Заявитель видит действующую подписку, а не заявку.
  await signInWithPassword(page, BUYER);
  await page.goto("/en/me/analytics");
  await expect(page.getByTestId("analytics-active")).toBeVisible();
  await expect(page.getByTestId("analytics-pending")).toHaveCount(0);
});
