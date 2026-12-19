// Оболочка §22 так, как её встречает человек с телефона: три вкладки внизу,
// профиль за кругом в шапке, никакой шапки сайта, и экран без связи, который
// честно говорит, что цифра может быть старой.
//
// Макет, принятый владельцем 2026-12-06: внизу три вкладки (главная, зарядка,
// биржа), профиль — круг слева в шапке, кошелёк сложен в главный экран.

import { test, expect } from "@playwright/test";
import { signInWithPassword } from "./login";

import bcrypt from "bcryptjs";
import { overflow } from "./overflow";
import { FIXTURE_PASSWORD, e2ePrisma } from "./env";

const prisma = e2ePrisma();
const USER = { username: "e2e_mobile_shell", password: FIXTURE_PASSWORD };

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await prisma.user.deleteMany({ where: { username: USER.username } });
  await prisma.user.create({
    data: {
      username: USER.username,
      passwordHash: await bcrypt.hash(USER.password, 10),
    },
  });
});

test.afterAll(async () => {
  await prisma.user.deleteMany({ where: { username: USER.username } });
  await prisma.$disconnect();
});

test("a guest sees three tabs and no site header", async ({ page }) => {
  await page.goto("/ru/app");
  await expect(page.locator("[data-tab]")).toHaveCount(3);
  await expect(page.locator("[data-tab=wallet]")).toHaveCount(0);
  await expect(page.locator("[data-tab=more]")).toHaveCount(0);
  // Шапку сайта с гамбургером глотает ChromeGate: у телефона своя шапка —
  // круг профиля и знак §20, — и в ней гамбургера нет.
  await expect(page.getByTestId("site-menu-button")).toHaveCount(0);
  await expect(page.getByTestId("app-avatar")).toBeVisible();
});

test("a signed-in person gets the same three tabs and the balance on the home screen", async ({
  page,
}) => {
  await signInWithPassword(page, USER, "ru");
  await page.goto("/ru/app");
  await expect(page.locator("[data-tab]")).toHaveCount(3);
  await expect(page.locator("[data-tab=exchange]")).toBeVisible();
  await expect(page.getByTestId("status-badge")).toBeVisible();
  await expect(page.getByTestId("kwh-balance")).toBeVisible();
  await expect(page.locator("[data-action]")).toHaveCount(0);
});

test("the circle in the header opens the profile", async ({ page }) => {
  await signInWithPassword(page, USER, "ru");
  await page.goto("/ru/app");
  await page.getByTestId("app-avatar").click();
  await expect(page).toHaveURL(/\/ru\/app\/profile$/);
  await expect(page.getByTestId("profile-username")).toBeVisible();
});

test("the profile board lists the account group and the way out", async ({ page }) => {
  await signInWithPassword(page, USER, "ru");
  await page.goto("/ru/app/profile");
  await expect(page.locator("[data-group=account]")).toBeVisible();
  await expect(page.getByTestId("tile-profileLogin")).toBeVisible();
  await expect(page.getByTestId("tile-signOut")).toBeVisible();
  // Станции у этой записи нет — вместо пульта продаж стоит дверь в листинг.
  await expect(page.getByTestId("tile-station")).toHaveCount(0);
  await expect(page.getByTestId("tile-producer")).toBeVisible();
  // Панель оператора — только оператору платформы.
  await expect(page.getByTestId("tile-admin")).toHaveCount(0);
});

test("a closed possibility stays a tile and says what it waits for", async ({ page }) => {
  await signInWithPassword(page, USER, "ru");
  await page.goto("/ru/app/profile");
  const identity = page.getByTestId("tile-identity");
  await expect(identity).toBeVisible();
  await expect(identity).toHaveAttribute("aria-disabled", "true");
  await expect(identity).toContainText("ждёт провайдера");

  // Решение владельца 2026-12-19: банковского счёта и карты в проекте нет —
  // не закрытая плитка, а ни одной плитки.
  await expect(page.getByTestId("tile-card")).toHaveCount(0);
  await expect(page.getByTestId("tile-account")).toHaveCount(0);
});

test("the old hub address still leads somewhere: to the profile", async ({ page }) => {
  await signInWithPassword(page, USER, "ru");
  await page.goto("/ru/app/more");
  await expect(page).toHaveURL(/\/ru\/app\/profile$/);
});

test("nothing on the profile board hangs over the edge of a phone", async ({ page }) => {
  await signInWithPassword(page, USER, "ru");
  for (const width of [360, 412]) {
    await page.setViewportSize({ width, height: 780 });
    await page.goto("/ru/app/profile");
    await expect(page.locator("[data-group=account]")).toBeVisible();
    const worst = await overflow(page);
    expect(worst.out, `${width}px: ${worst.who}`).toBeLessThanOrEqual(1);
  }
});

test("the offline screen says its figure may be stale", async ({ page }) => {
  await page.goto("/ru/app/offline");
  await expect(page.getByTestId("offline-screen")).toBeVisible();
  await expect(page.getByText("Цифра может быть устаревшей.")).toBeVisible();
});
