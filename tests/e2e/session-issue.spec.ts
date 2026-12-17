// Пункт 0 дополнения (ред. 5) — вход после смены пароля, роли и разблокировки.
//
// Пункт 6 сделал сверку сеанса с базой, и вместе с ней завёл ошибку, которую
// одними модульными тестами видно не было: колбэк `jwt` на входе сверял версию
// токена, которой у только что выписанного токена нет. Для учётки, которой
// хоть раз меняли пароль, роль или снимали блокировку, версия в базе уже не
// ноль — и человек с верным паролем попадал обратно на страницу входа. Здесь
// это проверяется так, как это видит человек: через форму, в браузере.

import { test, expect } from "@playwright/test";

import { hashPassword } from "@/lib/password";
import {
  blockUser,
  bumpTokenVersion,
  setUserRole,
  unblockUser,
} from "@/lib/account-state/account-state";
import { signInWithPassword } from "./login";
import { FIXTURE_PASSWORD, FIXTURE_NEW_PASSWORD, e2ePrisma } from "./env";

const prisma = e2ePrisma();
const PREFIX = "e2e_sessissue_";
/** Кто меняет роль и блокировку в прогоне: с ред. 7 §3 это обязательный аргумент. */
const E2E_BY = { actor: "script:e2e-session-issue" };

test.describe.configure({ mode: "serial" });

async function wipe() {
  const users = await prisma.user.findMany({
    where: { username: { startsWith: PREFIX } },
    select: { id: true },
  });
  const ids = users.map((u) => u.id);
  if (ids.length) {
    await prisma.auditLog.deleteMany({ where: { entity: "User", entityId: { in: ids } } });
  }
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

/** Свежая учётка с паролем прогона. Возвращает ник и id. */
async function fixture(name: string, password = FIXTURE_PASSWORD) {
  const username = `${PREFIX}${name}`;
  const user = await prisma.user.create({
    data: { username, passwordHash: await hashPassword(password), role: "USER" },
  });
  return { id: user.id, username, password };
}

test.beforeAll(wipe);
test.afterAll(async () => {
  await wipe();
  await prisma.$disconnect();
});

test("после смены пароля вход новым паролем проходит", async ({ page }) => {
  const user = await fixture("pwd");
  // Ровно то, что делает смена пароля: новый хеш и +1 к версии.
  await prisma.user.update({
    where: { id: user.id },
    data: { passwordHash: await hashPassword(FIXTURE_NEW_PASSWORD) },
  });
  await bumpTokenVersion(user.id, "password.changed");

  await signInWithPassword(page, { username: user.username, password: FIXTURE_NEW_PASSWORD });
  await expect(page).toHaveURL(/\/en\/me(\/|$)/);
});

test("после смены роли вход проходит", async ({ page }) => {
  const user = await fixture("role");
  await setUserRole(user.id, "ADMIN", E2E_BY);

  await signInWithPassword(page, { username: user.username, password: user.password });
  await expect(page).toHaveURL(/\/en\/me(\/|$)/);
});

test("после разблокировки вход проходит", async ({ page }) => {
  const user = await fixture("unblock");
  await blockUser(user.id, "проверка ред. 5", E2E_BY);
  await unblockUser(user.id, E2E_BY);

  await signInWithPassword(page, { username: user.username, password: user.password });
  await expect(page).toHaveURL(/\/en\/me(\/|$)/);
});

test("заблокированная учётка не входит и новым входом", async ({ page }) => {
  const user = await fixture("blocked");
  await blockUser(user.id, "проверка ред. 5", E2E_BY);

  await page.goto("/en/login");
  await page.fill('input[name="username"]', user.username);
  await page.fill('input[name="password"]', user.password);
  await page.locator('form:has(input[name="password"]) button[type="submit"]').click();

  // Со страницы входа никуда не ушли: пароль верен, а учётка закрыта.
  await page.waitForTimeout(1500);
  await expect(page).toHaveURL(/\/login/);
});
