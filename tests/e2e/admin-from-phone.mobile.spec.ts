// §9 на телефоне. Владелец 2026-12-06: «зашёл в кабинет, а плитки Admin нет».
// В оболочке §22 шапку сайта с гамбургером глотает ChromeGate, а в хабе
// раздела панели не было вовсе — из приложения в админку попасть было нельзя.
//
// Второе, что проверяется здесь: роль читается из базы. В куке входа лежит её
// снимок на момент входа, и человек, которому роль выдали позже, не увидел бы
// панель до следующего входа.

import { test, expect } from "@playwright/test";
import { signInWithPassword } from "./login";

import bcrypt from "bcryptjs";
import { FIXTURE_PASSWORD, e2ePrisma } from "./env";

const prisma = e2ePrisma();
const USER = { username: "e2e_phone_admin", password: FIXTURE_PASSWORD };

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await prisma.user.deleteMany({ where: { username: USER.username } });
  await prisma.user.create({
    data: {
      username: USER.username,
      passwordHash: await bcrypt.hash(USER.password, 10),
      role: "USER",
    },
  });
});

test.afterAll(async () => {
  await prisma.user.deleteMany({ where: { username: USER.username } });
  await prisma.$disconnect();
});

test("обычной учётной записи плитки панели в профиле не показывают", async ({ page }) => {
  await prisma.user.update({
    where: { username: USER.username },
    data: { role: "USER" },
  });
  await signInWithPassword(page, USER, "ru");
  await page.goto("/ru/app/profile");
  await expect(page.locator("[data-group=account]")).toBeVisible();
  await expect(page.locator("[data-group=panel]")).toHaveCount(0);
  await expect(page.locator("[data-section=admin]")).toHaveCount(0);
});

test("оператор платформы открывает панель плиткой из профиля", async ({ page }) => {
  await signInWithPassword(page, USER, "ru");
  // Роль выдана уже после входа: куке о ней ничего не известно.
  await prisma.user.update({
    where: { username: USER.username },
    data: { role: "ADMIN" },
  });

  await page.goto("/ru/app/profile");
  const tile = page.locator("[data-section=admin]");
  await expect(tile).toBeVisible();
  await tile.click();

  await expect(page).toHaveURL(/\/ru\/admin$/);
  await expect(page.getByTestId("admin-sections")).toBeVisible();
  // И дверь назад в приложение — иначе из панели в оболочку не вернуться.
  await expect(page.getByRole("link", { name: "← Poolwatt" })).toBeVisible();
});
