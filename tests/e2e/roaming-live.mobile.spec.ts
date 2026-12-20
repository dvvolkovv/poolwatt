// Экран 6 единого ТЗ — ход зарядки на чужой станции, в браузере.
//
// Гейта у этого экрана нет нарочно: свои зарядки человек видит и после того,
// как договор с хабом кончится, — он по ним отчитывается и спорит о суммах.
// Поэтому весь файл работает на обычной репетиционной сборке, с настоящими
// строками сеансов в базе.
//
// Главное, что проверяется: чужой сеанс не существует даже по прямому адресу,
// и молчание сети не стирает последнюю цифру — рядом с ней написан её возраст.

import { test, expect } from "@playwright/test";
import { signInWithPassword } from "./login";
import { E2E_BASE_URL, e2ePrisma } from "./env";
import {
  makeRoamingBase,
  makeSession,
  makeStation,
  wipeRoaming,
  type RoamingFixture,
} from "./roaming-driver";

const prisma = e2ePrisma();
const PREFIX = "rliv";

test.describe.configure({ mode: "serial" });
test.use({ baseURL: E2E_BASE_URL });

let fx: RoamingFixture;
let live: { id: string };
let foreign: { id: string };
let finished: { id: string };

test.beforeAll(async () => {
  await wipeRoaming(prisma, PREFIX);
  fx = await makeRoamingBase(prisma, PREFIX);
  const station = await makeStation(prisma, fx, {
    suffix: "a",
    evses: [{ suffix: "1", connectors: [{ connectorId: "1" }] }],
  });

  // Время считается до последнего слова хаба, а не до «сейчас»: 19 минут назад
  // старт, 4 минуты назад последнее слово — ровно 15 минут на таймере.
  const base = Date.now();
  live = await makeSession(prisma, fx, {
    suffix: "live",
    status: "CHARGING",
    evseId: station.evseIds[0],
    energyKwh: 12.5,
    runningCost: 17,
    holdAmount: 20,
    startedAt: new Date(base - 19 * 60_000),
    lastSeenAt: new Date(base - 4 * 60_000),
  });

  foreign = await makeSession(prisma, fx, {
    suffix: "foreign",
    userId: fx.other.id,
    status: "CHARGING",
    evseId: station.evseIds[0],
  });

  finished = await makeSession(prisma, fx, {
    suffix: "done",
    status: "COMPLETED",
    evseId: station.evseIds[0],
    energyKwh: 31.2,
    runningCost: 14,
    startedAt: new Date(base - 90 * 60_000),
    lastSeenAt: new Date(base - 60 * 60_000),
    endedAt: new Date(base - 60 * 60_000),
  });
});

test.afterAll(async () => {
  await wipeRoaming(prisma, PREFIX);
  await prisma.$disconnect();
});

test("чужая зарядка не существует даже по прямому адресу", async ({ page }) => {
  await signInWithPassword(page, fx.driver);
  const res = await page.goto(`/en/app/roaming/s/${foreign.id}`);
  // 404, а не «доступ запрещён»: существование чужой зарядки — тоже сведения.
  expect(res?.status()).toBe(404);
});

test("своя зарядка показана величинами, а её возраст — словами", async ({ page }) => {
  await signInWithPassword(page, fx.driver);
  await page.goto(`/en/app/roaming/s/${live.id}`);

  await expect(page.getByText("12.50")).toBeVisible();
  await expect(page.getByText("15:00")).toBeVisible();
  await expect(page.getByText("17.00 EUR")).toBeVisible();
  // 17 из 20 — восемьдесят пять процентов, и это за порогом предупреждения.
  await expect(page.getByText("85%")).toBeVisible();
  await expect(page.getByText("More than 80% of the held amount is used")).toBeVisible();
  await expect(page.getByTestId("roaming-live-stale")).toContainText(/updated \d+ min ago/);
});

test("остановить просят хаб, и пока хаба нет — это сказано, а сеанс цел", async ({ page }) => {
  await signInWithPassword(page, fx.driver);
  await page.goto(`/en/app/roaming/s/${live.id}`);

  await page.getByTestId("roaming-stop").click();
  await expect(page.getByTestId("roaming-stop-error")).toContainText(
    "Roaming through the hub is not connected yet",
  );

  const row = await prisma.roamingSession.findUniqueOrThrow({ where: { id: live.id } });
  expect(row.status).toBe("CHARGING");
});

test("кончившаяся зарядка ждёт итог оператора и не предлагает ни стоп, ни чек", async ({
  page,
}) => {
  await signInWithPassword(page, fx.driver);
  await page.goto(`/en/app/roaming/s/${finished.id}`);

  await expect(page.getByText("Finished. Waiting for the operator's final record")).toBeVisible();
  await expect(page.getByTestId("roaming-stop")).toBeHidden();
  await expect(page.getByRole("link", { name: "Receipt" })).toBeHidden();
  // Поддержка — единственное действие, которое тут осталось.
  await expect(page.getByRole("link", { name: "Support" })).toBeVisible();
});

test("молчание сети не стирает последнюю цифру", async ({ page }) => {
  // Опрос идёт раз в 15 секунд; нужно пережить два круга, поэтому случай
  // медленный нарочно.
  test.setTimeout(90_000);

  await signInWithPassword(page, fx.driver);
  await page.goto(`/en/app/roaming/s/${live.id}`);
  await expect(page.getByText("12.50")).toBeVisible();

  await page.context().setOffline(true);
  await page.waitForTimeout(35_000);

  await expect(page.getByText("12.50")).toBeVisible();
  await expect(page.getByText("17.00 EUR")).toBeVisible();
  await expect(page.getByTestId("roaming-live-stale")).toContainText(/updated \d+ min ago/);

  await page.context().setOffline(false);
});
