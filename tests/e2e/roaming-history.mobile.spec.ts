// Экран 8 единого ТЗ — история роуминговых зарядок, в браузере.
//
// Выгрузка идёт тем же читателем, что и страница: разойдись они — человек
// сверял бы экран с файлом и не сходился. Поэтому в файле рядом стоят обе
// проверки, и в выгрузке проверяется именно шапка и пояс станции: без пояса
// дата пражского сеанса и дата того же сеанса в Киеве расходятся на день.

import { test, expect } from "@playwright/test";
import { signInWithPassword } from "./login";
import { E2E_BASE_URL, e2ePrisma } from "./env";
import {
  makeCdr,
  makeRoamingBase,
  makeSession,
  makeStation,
  wipeRoaming,
  type RoamingFixture,
} from "./roaming-driver";

const prisma = e2ePrisma();
const PREFIX = "rhst";

/** Сколько сеансов заводит фикстура: страница держит 20, значит нужна 21-я. */
const SESSIONS = 22;
const DAY_MS = 24 * 60 * 60_000;

test.describe.configure({ mode: "serial" });
test.use({ baseURL: E2E_BASE_URL });

let fx: RoamingFixture;
let base: number;
let withReceipt: { id: string };
let newestSessionId: string;

test.beforeAll(async () => {
  await wipeRoaming(prisma, PREFIX);
  fx = await makeRoamingBase(prisma, PREFIX);
  const station = await makeStation(prisma, fx, {
    suffix: "a",
    evses: [{ suffix: "1", connectors: [{ connectorId: "1" }] }],
  });

  base = Date.now();
  // По сеансу в день: свежий — первый, двадцать второй — на второй странице.
  for (let day = 1; day <= SESSIONS; day++) {
    const at = new Date(base - day * DAY_MS);
    const row = await makeSession(prisma, fx, {
      suffix: `d${String(day).padStart(2, "0")}`,
      status: "SETTLED",
      evseId: station.evseIds[0],
      evseRowId: station.evseRowIds[0],
      energyKwh: 12.5,
      runningCost: 10,
      startedAt: at,
      lastSeenAt: at,
      endedAt: at,
      createdAt: at,
    });
    if (day === 1) {
      withReceipt = row;
      newestSessionId = row.sessionId;
      await makeCdr(prisma, fx, {
        suffix: "a",
        sessionRowId: row.id,
        evseId: station.evseIds[0]!,
      });
    }
  }
});

test.afterAll(async () => {
  await wipeRoaming(prisma, PREFIX);
  await prisma.$disconnect();
});

test("у кого зарядок не было — так и написано", async ({ page }) => {
  await signInWithPassword(page, { username: fx.other.username, password: fx.other.password });
  await page.goto("/en/app/roaming/history");

  await expect(page.getByTestId("roaming-history-empty")).toContainText(
    "No charging sessions yet",
  );
  // Выгрузка предлагается и пустому списку: файл с одной шапкой — тоже ответ.
  await expect(page.getByTestId("roaming-history-csv")).toBeVisible();
});

test("страница держит двадцать строк, и у сеанса с итогом есть чек", async ({ page }) => {
  await signInWithPassword(page, fx.driver);
  await page.goto("/en/app/roaming/history");

  const rows = page.locator('a[href*="/app/roaming/s/"]').filter({ hasText: "12.50" });
  await expect(rows).toHaveCount(20);

  await expect(page.getByText("10.00 EUR").first()).toBeVisible();
  await expect(page.getByText("Settled").first()).toBeVisible();

  await expect(
    page.locator(`a[href="/en/app/roaming/s/${withReceipt.id}/receipt"]`),
  ).toBeVisible();
});

test("«ещё» открывает вторую страницу с остатком", async ({ page }) => {
  await signInWithPassword(page, fx.driver);
  await page.goto("/en/app/roaming/history");

  await page.getByRole("link", { name: "Older" }).click();
  await expect(page).toHaveURL(/cursor=/);

  const rows = page.locator('a[href*="/app/roaming/s/"]').filter({ hasText: "12.50" });
  await expect(rows).toHaveCount(SESSIONS - 20);
  // Третьей страницы нет: «ещё» пропало.
  await expect(page.getByRole("link", { name: "Older" })).toBeHidden();
});

test("фильтр дат отрезает старое", async ({ page }) => {
  await signInWithPassword(page, fx.driver);

  // Полночь позавчерашнего дня: под неё подпадают сеансы трёх последних суток.
  const from = new Date(base - 3 * DAY_MS).toISOString().slice(0, 10);
  await page.goto(`/en/app/roaming/history?from=${from}`);

  const rows = page.locator('a[href*="/app/roaming/s/"]').filter({ hasText: "12.50" });
  await expect(rows).toHaveCount(3);
  await expect(page.getByRole("link", { name: "Older" })).toBeHidden();
});

test("выгрузка CSV отдаётся файлом, с шапкой и поясом станции", async ({ page }) => {
  await signInWithPassword(page, fx.driver);
  await page.goto("/en/app/roaming/history");

  const href = await page.getByTestId("roaming-history-csv").getAttribute("href");
  expect(href).toBe("/api/v1/charging/sessions?format=csv");

  const file = await page.request.get(href!);
  expect(file.status()).toBe(200);
  expect(file.headers()["content-type"]).toBe("text/csv; charset=utf-8");
  expect(file.headers()["content-disposition"]).toContain("poolwatt-roaming-sessions.csv");

  const text = await file.text();
  const lines = text.split("\n");
  expect(lines[0]).toBe(
    "started;time_zone;station;operator;evse_id;status;kwh;cost;currency;session_id",
  );
  // Пояс станции — отдельной колонкой, иначе дата сеанса не сходится с чеком.
  expect(text).toContain("Europe/Bratislava");
  expect(text).toContain(newestSessionId);
  // Выгрузка — не страница: в файл уходят все сеансы, а не первые двадцать.
  expect(lines.filter((line) => line.includes(`${PREFIX}-ses-`))).toHaveLength(SESSIONS);
});

test("выгрузка слушается того же фильтра дат, что и страница", async ({ page }) => {
  await signInWithPassword(page, fx.driver);

  const from = new Date(base - 3 * DAY_MS).toISOString().slice(0, 10);
  await page.goto(`/en/app/roaming/history?from=${from}`);

  const href = await page.getByTestId("roaming-history-csv").getAttribute("href");
  expect(href).toContain(`from=${from}`);

  const file = await page.request.get(href!);
  const text = await file.text();
  expect(text.split("\n").filter((line) => line.includes(`${PREFIX}-ses-`))).toHaveLength(3);
  expect(text).toContain(newestSessionId);
});
