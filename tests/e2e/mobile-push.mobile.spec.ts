// §25 — экран «Уведомления» на доске профиля в телефоне.
//
// Проверяется то, что увидит человек **без** ключей и без плагина оболочки:
// список устройств пуст, кнопки включения нет, и вместо неё — честная строка о
// том, что уведомления работают в приложении. Это не заглушка, а настоящее
// состояние браузера: токен доставки выдаёт сам телефон, веб-страница его
// получить не может.
//
// Включение с токеном здесь не проверяется и проверено быть не может:
// разрешение даёт система телефона, а токен — Firebase. Это шаг владельца
// (ключи и плагин в оболочках).

import { test, expect } from "@playwright/test";
import bcrypt from "bcryptjs";
import { signInWithPassword } from "./login";
import { E2E_BASE_URL, FIXTURE_PASSWORD, e2ePrisma } from "./env";

const prisma = e2ePrisma();

const ME = { username: "e2e_push_me", password: FIXTURE_PASSWORD };

test.describe.configure({ mode: "serial" });
test.use({ baseURL: E2E_BASE_URL, viewport: { width: 390, height: 844 } });

let meId = "";

async function wipe() {
  await prisma.pushToken.deleteMany({ where: { user: { username: ME.username } } });
  await prisma.user.deleteMany({ where: { username: ME.username } });
}

test.beforeAll(async () => {
  await wipe();
  const user = await prisma.user.create({
    data: {
      username: ME.username,
      passwordHash: await bcrypt.hash(ME.password, 10),
      emailVerified: new Date(),
    },
  });
  meId = user.id;
});

test.afterAll(wipe);

test("в браузере экран не обещает уведомлений, которых там не бывает", async ({ page }) => {
  await signInWithPassword(page, ME);
  await page.goto("/ru/app/profile");

  const section = page.getByTestId("push-notifications");
  await expect(section).toBeVisible();
  await expect(page.getByTestId("push-web-only")).toBeVisible();
  await expect(page.getByTestId("push-enable")).toHaveCount(0);
  await expect(section).toContainText("письмом");
});

test("зарегистрированное устройство видно в списке и выключается", async ({ page }) => {
  await prisma.pushToken.create({
    data: {
      userId: meId,
      token: "e2e-push-token-of-this-phone",
      platform: "ANDROID",
      deviceName: "Pixel 8",
    },
  });

  await signInWithPassword(page, ME);
  await page.goto("/ru/app/profile");

  const section = page.getByTestId("push-notifications");
  await expect(section).toContainText("Pixel 8");

  await section.getByTestId("push-off").first().click();
  await expect(section).not.toContainText("Pixel 8");

  const row = await prisma.pushToken.findUnique({
    where: { token: "e2e-push-token-of-this-phone" },
  });
  // Строка остаётся: по ней видно, почему уведомления перестали приходить.
  expect(row?.revokedReason).toBe("self");
});
