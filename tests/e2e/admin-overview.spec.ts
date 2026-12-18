// §9 «Панель оператора»: оглавление панели и путь к ней из кабинета.
//
// До 2026-12-06 `/admin` отдавал 404, и попасть в панель можно было только
// зная адрес очереди. Владелец: «я не понимаю, где у нас админка».

import { test, expect } from "@playwright/test";
import { signInWithPassword } from "./login";

import bcrypt from "bcryptjs";
import { FIXTURE_PASSWORD, e2ePrisma } from "./env";
import { ADMIN_SECTIONS } from "@/lib/admin/overview";

const prisma = e2ePrisma();

const OPERATOR = { username: "e2e_adminov_operator", password: FIXTURE_PASSWORD };
const PLAIN = { username: "e2e_adminov_user", password: FIXTURE_PASSWORD };

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  const hash = await bcrypt.hash(OPERATOR.password, 10);
  await prisma.user.upsert({
    where: { username: OPERATOR.username },
    update: { passwordHash: hash, role: "ADMIN" },
    create: { username: OPERATOR.username, passwordHash: hash, role: "ADMIN" },
  });
  await prisma.user.upsert({
    where: { username: PLAIN.username },
    update: { passwordHash: hash, role: "USER" },
    create: { username: PLAIN.username, passwordHash: hash, role: "USER" },
  });
});

test.afterAll(async () => {
  await prisma.user.deleteMany({
    where: { username: { in: [OPERATOR.username, PLAIN.username] } },
  });
  await prisma.$disconnect();
});

test("оператор доходит до панели из кабинета и видит все разделы", async ({ page }) => {
  await signInWithPassword(page, OPERATOR);
  // Вход уводит браузер на абсолютный `NEXTAUTH_URL` (https://poolwatt.com),
  // а cookie сессии поставлена на базовый адрес теста — поэтому в кабинет
  // возвращаемся относительной ссылкой, иначе страница считает нас гостем.
  await page.goto("/en/me");

  // Кабинет → доска оператора → оглавление панели.
  await page.getByTestId("tile-operator").click();
  await page.waitForURL(/\/en\/me\/g\/operator$/);
  await page.getByTestId("tile-adminOverview").click();
  await page.waitForURL(/\/en\/admin$/);

  // Число берём из самого списка разделов: записанное руками, оно устаревало
  // с каждым новым разделом, а падение читалось как поломка панели.
  const cards = page.getByTestId("admin-sections").locator("> a");
  await expect(cards).toHaveCount(ADMIN_SECTIONS.length);
  await expect(page.getByTestId("admin-section-listings")).toBeVisible();
  await expect(page.getByTestId("admin-section-receiptClaims")).toBeVisible();

  // Карточка ведёт в свою очередь.
  await page.getByTestId("admin-section-listings").click();
  await page.waitForURL(/\/en\/admin\/listings/);
});

test("обычному пользователю панели нет", async ({ page }) => {
  await signInWithPassword(page, PLAIN);
  const response = await page.goto("/en/admin");
  expect(response?.status()).toBe(404);
  await expect(page.getByTestId("admin-sections")).toHaveCount(0);
});
