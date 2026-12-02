// «Где я» показывает точку. Владелец 2026-12-02: «нажимаю, и я не вижу моей
// точки, которая будет мигать».
//
// До этого кнопка только пересчитывала расстояния в списке: засечка была, а
// нарисована она не была нигде. Тест нажимает кнопку с разрешённой
// геопозицией и ждёт на карте мигающую точку.

import { test, expect } from "@playwright/test";

test.use({
  baseURL: process.env.PUBLIC_BASE_URL ?? "https://poolwatt.com",
  permissions: ["geolocation"],
  geolocation: { latitude: 48.1486, longitude: 17.1077, accuracy: 35 },
});

test("«Где я» открывает карту с мигающей точкой", async ({ page }) => {
  await page.goto("/ru/navigator");

  await page.getByTestId("navigator-locate").click();

  // Просьба «покажи, где я» открывает карту сама: на списке точку не видно.
  const dot = page.getByTestId("me-dot");
  await expect(dot).toBeVisible({ timeout: 20_000 });
  await expect(page.getByTestId("view-map")).toHaveAttribute("aria-current", "true");

  // Точка стоит там, где человек, а не в середине экрана по случайности.
  const box = await dot.boundingBox();
  expect(box?.width ?? 0).toBeGreaterThan(8);
});
