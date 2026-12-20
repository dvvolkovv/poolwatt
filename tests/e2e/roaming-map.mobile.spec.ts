// Экран 1 единого ТЗ — карта станций партнёров, в браузере.
//
// Модульные тесты знают про пины и фильтры всё; браузер проверяет то, чего
// модуль проверить не может: карта рисуется под живым входом, клиент дотягивает
// станции по видимому полю, а при потере связи пины остаются на месте и рядом
// появляется метка их возраста — требование ТЗ к интерфейсу.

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
const PREFIX = "rmap";

test.describe.configure({ mode: "serial" });
test.use({ baseURL: E2E_BASE_URL });

let fx: RoamingFixture;

test.beforeAll(async () => {
  // Уборка и до прогона: прогон, убитый на середине, оставляет строки.
  await wipeRoaming(prisma, PREFIX);
  fx = await makeRoamingBase(prisma, PREFIX);
  const tariff = await makeTariff(prisma, fx);

  // Обе станции — внутри первого кадра страницы (16.6–17.6 × 47.9–48.4) и
  // внутри видимого поля карты на её собственном первом приближении.
  await makeStation(prisma, fx, {
    suffix: "a",
    lat: 48.15,
    lng: 17.11,
    evses: [{ suffix: "1", connectors: [{ connectorId: "1", tariffIds: [tariff] }] }],
  });
  await makeStation(prisma, fx, {
    suffix: "b",
    lat: 48.2,
    lng: 17.2,
    evses: [{ suffix: "2", connectors: [{ connectorId: "1", tariffIds: [tariff] }] }],
  });
});

test.afterAll(async () => {
  await wipeRoaming(prisma, PREFIX);
  await prisma.$disconnect();
});

test("без договора с хабом карта рисуется и говорит, чего ждёт", async ({ page }) => {
  await signInWithPassword(page, fx.driver);
  await page.goto("/en/app/roaming");

  // Полотно карты есть: страница, которая падает от закрытой возможности, —
  // худший из способов о ней сообщить.
  await expect(page.getByTestId("roaming-map")).toBeVisible();
  await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible({ timeout: 15_000 });

  await expect(page.getByTestId("roaming-closed")).toContainText(
    "Roaming through the hub is not connected yet",
  );
  // «Станций тут нет» и «хаба нет вовсе» — разные слова, и тут второе.
  await expect(page.getByTestId("roaming-map-empty")).toContainText(
    "Roaming through the hub is not connected yet",
  );
  await expect(page.getByTestId("roaming-map-empty")).not.toContainText("No stations here");
  await expect(page.getByTestId("roaming-map-count")).toHaveText("0 found");
});

test("с карты открываются сканер и история", async ({ page }) => {
  await signInWithPassword(page, fx.driver);
  await page.goto("/en/app/roaming");

  await expect(page.getByRole("link", { name: "Scan the charger" })).toHaveAttribute(
    "href",
    "/en/app/roaming/scan",
  );
  await expect(page.getByRole("link", { name: "Charging history" })).toHaveAttribute(
    "href",
    "/en/app/roaming/history",
  );
});

test.describe("со станциями в каталоге", () => {
  test.use({ baseURL: E2E_ROAMING_BASE_URL ?? E2E_BASE_URL });
  test.skip(!E2E_ROAMING_BASE_URL, ROAMING_SKIP);

  test("обе станции в кадре сосчитаны", async ({ page }) => {
    await signInWithPassword(page, fx.driver);
    await page.goto("/en/app/roaming");

    await expect(page.locator("canvas.maplibregl-canvas")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("roaming-map-count")).toHaveText("2 found", { timeout: 20_000 });
    await expect(page.getByTestId("roaming-map-empty")).toBeHidden();
    await expect(page.getByTestId("roaming-closed")).toBeHidden();
  });

  test("потеря связи оставляет пины и называет их возраст", async ({ page }) => {
    // Случай нарочно долгий: метка появляется, когда последним данным больше
    // минуты, и порог этот — из требований ТЗ, а не из удобства прогона.
    test.setTimeout(180_000);

    await signInWithPassword(page, fx.driver);
    await page.goto("/en/app/roaming");
    await expect(page.getByTestId("roaming-map-count")).toHaveText("2 found", { timeout: 20_000 });

    await page.context().setOffline(true);

    // Пины на месте: пустая карта хуже вчерашней.
    await expect(page.getByTestId("roaming-map-empty")).toBeHidden();
    await expect(page.getByTestId("roaming-map-count")).toContainText("updated", {
      timeout: 120_000,
    });
    await expect(page.getByTestId("roaming-map-count")).toContainText("min ago");
    await expect(page.getByTestId("roaming-map-empty")).toBeHidden();

    await page.context().setOffline(false);
  });
});
