// §47 «вход с двухфакторной аутентификацией» — на живой сборке.
//
// Проверяется не кнопка, а смысл: сотрудник включает фактор у себя в
// настройках, выходит, входит снова через второй шаг; код восстановления
// работает ровно один раз; а сотрудник без фактора на рабочую страницу не
// попадает вовсе — его отправляют включать.

import { test, expect } from "@playwright/test";

import bcrypt from "bcryptjs";
import { signInWithPassword } from "./login";
import { currentCode } from "./two-factor";
import { codeAt, stepFor } from "../../src/lib/two-factor/totp";
import { FIXTURE_PASSWORD, e2ePrisma } from "./env";

const prisma = e2ePrisma();

// Один сотрудник, одно состояние фактора: первый случай требует, чтобы его не
// было, второй его включает. Параллельно это один и тот же человек в двух
// разных состояниях, поэтому — по порядку.
test.describe.configure({ mode: "serial" });

const STAFF = { username: "e2e_2fa_staff", password: FIXTURE_PASSWORD };
const SLUG = "e2e-2fa-network";

let operatorId: string;
let staffId: string;

async function wipe() {
  const user = await prisma.user.findUnique({ where: { username: STAFF.username } });
  if (user) {
    await prisma.twoFactorRecoveryCode.deleteMany({ where: { userId: user.id } });
    await prisma.userTwoFactor.deleteMany({ where: { userId: user.id } });
    await prisma.employee.deleteMany({ where: { userId: user.id } });
  }
  const operator = await prisma.chargerOperator.findUnique({ where: { slug: SLUG } });
  if (operator) {
    await prisma.staffRole.deleteMany({ where: { operatorId: operator.id } });
    await prisma.chargerOperator.deleteMany({ where: { id: operator.id } });
  }
}

test.beforeAll(async () => {
  await wipe();
  const hash = await bcrypt.hash(STAFF.password, 12);
  staffId = (
    await prisma.user.upsert({
      where: { username: STAFF.username },
      update: { passwordHash: hash },
      create: { username: STAFF.username, passwordHash: hash },
    })
  ).id;

  operatorId = (
    await prisma.chargerOperator.upsert({
      where: { slug: SLUG },
      update: {},
      create: { slug: SLUG, displayName: "E2E 2FA Network" },
    })
  ).id;
  const role = await prisma.staffRole.upsert({
    where: { operatorId_name: { operatorId, name: "ENGINEER" } },
    update: {},
    create: {
      operatorId,
      name: "ENGINEER",
      permissions: ["points.read", "workorders.read", "workorders.write"],
      builtIn: true,
    },
  });
  await prisma.employee.upsert({
    where: { operatorId_userId: { operatorId, userId: staffId } },
    update: {},
    create: { operatorId, userId: staffId, roleId: role.id, pointIds: [] },
  });
});

test.afterAll(async () => {
  await wipe();
  await prisma.user.deleteMany({ where: { username: STAFF.username } });
  await prisma.$disconnect();
});

test("сотрудника без второго фактора рабочая страница отправляет его включать", async ({
  page,
}) => {
  await signInWithPassword(page, STAFF);
  await page.goto("/en/me/work-orders");
  await expect(page).toHaveURL(/\/me\/settings\/two-factor/);
  await expect(page.getByText(/staff role/i)).toBeVisible();

  // И тем же ответом — метод API: иначе §47 обходился бы запросом к /v1.
  const answer = await page.request.get(
    `/api/v1/work-orders?operatorId=${operatorId}`,
  );
  expect(answer.status()).toBe(403);
  expect(await answer.json()).toMatchObject({ error: expect.stringContaining("§47") });
});

test("включение, выход, вход через второй шаг и код восстановления", async ({ page }) => {
  await signInWithPassword(page, STAFF);
  await page.goto("/en/me/settings/two-factor");

  // Включение: экран отдаёт секрет текстом — для устройства без камеры.
  await page.getByRole("button", { name: /turn on/i }).click();
  const secret = (await page.locator("code").first().innerText()).trim();
  expect(secret).toMatch(/^[A-Z2-7]{32}$/);

  await page.fill('input[name="code"]', currentCode(secret));
  await page.getByRole("button", { name: /^confirm$/i }).click();

  // Коды восстановления показываются один раз — здесь и сейчас.
  await expect(page.getByText(/recovery codes/i).first()).toBeVisible();
  const codes = await page.locator("ul.font-mono li").allInnerTexts();
  expect(codes).toHaveLength(10);

  // Рабочая страница теперь открывается.
  await page.goto("/en/me/work-orders");
  await expect(page).not.toHaveURL(/two-factor/);

  // Выход и вход заново: пароль больше не пускает один.
  await prisma.$executeRaw`SELECT 1`;
  await page.goto("/en/login");
  await page.context().clearCookies();
  await page.goto("/en/login");
  await page.fill('input[name="username"]', STAFF.username);
  await page.fill('input[name="password"]', STAFF.password);
  await page.locator('form:has(input[name="password"]) button[type="submit"]').click();
  await expect(page.locator('input[name="code"]')).toBeVisible();

  // Код не того шага не пускает, и форма остаётся на втором шаге.
  await page.fill('input[name="code"]', codeAt(secret, stepFor(Date.now()) - 5));
  await page.locator('form:has(input[name="code"]) button[type="submit"]').click();
  await expect(page.locator('input[name="code"]')).toBeVisible();

  // Код восстановления пускает — и только один раз.
  await page.fill('input[name="code"]', codes[0]);
  await page.locator('form:has(input[name="code"]) button[type="submit"]').click();
  await page.waitForURL(/\/en\/me(\/|$)/);

  await page.context().clearCookies();
  await page.goto("/en/login");
  await page.fill('input[name="username"]', STAFF.username);
  await page.fill('input[name="password"]', STAFF.password);
  await page.locator('form:has(input[name="password"]) button[type="submit"]').click();
  await page.fill('input[name="code"]', codes[0]);
  await page.locator('form:has(input[name="code"]) button[type="submit"]').click();
  await expect(page.locator('input[name="code"]')).toBeVisible();

  // А второй код — пускает.
  await page.fill('input[name="code"]', codes[1]);
  await page.locator('form:has(input[name="code"]) button[type="submit"]').click();
  await page.waitForURL(/\/en\/me(\/|$)/);
});
