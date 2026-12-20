// Экран 2 единого ТЗ — фильтры карты станций партнёров, в браузере.
//
// Разбор и сборка набора проверены модулем (`driver-filters.test.ts`); браузер
// проверяет три вещи, которых модуль не видит: лист открывается пальцем,
// применённый набор уходит в адрес (это и есть «сохранить» из ТЗ — найденный
// вид должен быть ссылкой), и закрытая оплата в PLWT честно предупреждает, что
// с ней не найдётся ничего.

import { test, expect } from "@playwright/test";
import { signInWithPassword } from "./login";
import { E2E_BASE_URL, E2E_ROAMING_BASE_URL, ROAMING_SKIP, e2ePrisma } from "./env";
import {
  makeRoamingBase,
  makeStation,
  makeTariff,
  wipeRoaming,
  type RoamingFixture,
} from "./roaming-driver";

const prisma = e2ePrisma();
const PREFIX = "rflt";

test.describe.configure({ mode: "serial" });
test.use({ baseURL: E2E_BASE_URL });

let fx: RoamingFixture;

test.beforeAll(async () => {
  await wipeRoaming(prisma, PREFIX);
  fx = await makeRoamingBase(prisma, PREFIX);
  const tariff = await makeTariff(prisma, fx);
  await makeStation(prisma, fx, {
    suffix: "a",
    lat: 48.15,
    lng: 17.11,
    evses: [
      {
        suffix: "1",
        maxPowerKw: 22,
        connectors: [{ connectorId: "1", maxPowerKw: 22, tariffIds: [tariff] }],
      },
    ],
  });
});

test.afterAll(async () => {
  await wipeRoaming(prisma, PREFIX);
  await prisma.$disconnect();
});

test("лист фильтров открывается, а применённый набор уходит в адрес", async ({ page }) => {
  await signInWithPassword(page, fx.driver);
  await page.goto("/en/app/roaming");
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible({ timeout: 15_000 });

  await page.getByTestId("roaming-filters").click();
  const sheet = page.getByTestId("roaming-filter-sheet");
  await expect(sheet).toBeVisible();

  await sheet.getByLabel("Power, kW — from").fill("50");
  await sheet.getByRole("button", { name: "Apply" }).click();

  await expect(sheet).toBeHidden();
  await expect(page).toHaveURL(/powerMin=50/);
  // Цифра на кнопке — сколько условий включено; вилка мощности считается одним.
  await expect(page.getByTestId("roaming-filters")).toContainText("1");
});

test("сброс очищает и набор, и адрес", async ({ page }) => {
  await signInWithPassword(page, fx.driver);
  await page.goto("/en/app/roaming?powerMin=50&free=1");
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("roaming-filters")).toContainText("2");

  await page.getByTestId("roaming-filters").click();
  await page.getByTestId("roaming-filter-sheet").getByRole("button", { name: "Reset" }).click();

  await expect(page).not.toHaveURL(/powerMin/);
  await expect(page).not.toHaveURL(/free=1/);
  await expect(page.getByTestId("roaming-filters")).toHaveText("Filters");
});

test("оплата в PLWT закрыта — условие предупреждает об этом до применения", async ({ page }) => {
  await signInWithPassword(page, fx.driver);
  await page.goto("/en/app/roaming");
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible({ timeout: 15_000 });

  await page.getByTestId("roaming-filters").click();
  const sheet = page.getByTestId("roaming-filter-sheet");
  const plwt = sheet.getByLabel("Payable in PLWT");

  // Пока условие не включено, предупреждать не о чем.
  await expect(sheet).not.toContainText("Paying in PLWT is not switched on");
  await plwt.check();
  await expect(sheet).toContainText("Paying in PLWT is not switched on");
});

test.describe("со станциями в каталоге", () => {
  test.use({ baseURL: E2E_ROAMING_BASE_URL ?? E2E_BASE_URL });
  test.skip(!E2E_ROAMING_BASE_URL, ROAMING_SKIP);

  test("фильтр мощности убирает станцию, и сказано «пусто», а не «нет хаба»", async ({ page }) => {
    await signInWithPassword(page, fx.driver);

    await page.goto("/en/app/roaming");
    await expect(page.getByTestId("roaming-map-count")).toHaveText("1 found", { timeout: 20_000 });

    // Станция на 22 кВт под вилку «от 150» не подходит.
    await page.goto("/en/app/roaming?powerMin=150");
    await expect(page.getByTestId("roaming-map-count")).toHaveText("0 found", { timeout: 20_000 });
    await expect(page.getByTestId("roaming-map-empty")).toContainText("No stations here");
    await expect(page.getByTestId("roaming-map-empty")).not.toContainText("not connected yet");
  });

  test("условие стандарта разъёма работает с обеих сторон", async ({ page }) => {
    await signInWithPassword(page, fx.driver);

    await page.goto("/en/app/roaming?connector=IEC_62196_T2");
    await expect(page.getByTestId("roaming-map-count")).toHaveText("1 found", { timeout: 20_000 });

    await page.goto("/en/app/roaming?connector=CHADEMO");
    await expect(page.getByTestId("roaming-map-count")).toHaveText("0 found", { timeout: 20_000 });
  });
});
