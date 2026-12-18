import { test, expect } from "@playwright/test";

test("landing /en renders hero + producer section", async ({ page }) => {
  const consoleErrors: string[] = [];
  const failed: Array<{ url: string; status: number }> = [];

  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  });
  page.on("response", (resp) => {
    if (resp.status() >= 400) failed.push({ url: resp.url(), status: resp.status() });
  });

  const response = await page.goto("/en", { waitUntil: "domcontentloaded" });
  expect(response?.status()).toBe(200);

  // H1 is the hero headline — split across translation slugs but always present.
  await expect(page.locator("h1").first()).toBeVisible();

  // Top producers section anchor.
  await expect(page.getByRole("heading", { name: /top producers/i })).toBeVisible();

  // Surface non-benign 4xx/5xx subresource failures, but don't fail the test
  // on them — Phase 1 has mock producer avatars that legitimately 404.
  // Log so a future iteration can audit + fix the underlying URLs.
  const realFailed = failed.filter(
    (f) => !/favicon|\.ico|__nextjs_/.test(f.url),
  );
  if (realFailed.length > 0) {
    console.warn("[smoke] subresource 4xx/5xx:", realFailed.map((f) => `${f.status} ${f.url}`));
  }

  const realConsole = consoleErrors.filter(
    (e) => !/favicon|EventSource|ChunkLoadError|HMR|hot-update|Failed to load resource/i.test(e),
  );
  expect(realConsole, realConsole.join("\n")).toEqual([]);
});

test("landing /ru also renders (i18n smoke)", async ({ page }) => {
  const response = await page.goto("/ru", { waitUntil: "domcontentloaded" });
  expect(response?.status()).toBe(200);
  await expect(page.locator("h1").first()).toBeVisible();
});

// Этап 5 единого ТЗ: лендинг собран из семи блоков, и каждый обязан быть на
// странице. Якоря проверяются как якоря, а не по тексту: тексты переводятся,
// а на них ссылаются кнопки аудиторий и призывы.
const LANDING_SECTIONS = [
  "mission",
  "how-it-works",
  "energy-map",
  "participants",
  "mobile-app",
  "trust",
  "act",
];

test("landing /ru carries all seven concept sections", async ({ page }) => {
  const response = await page.goto("/ru", { waitUntil: "domcontentloaded" });
  expect(response?.status()).toBe(200);

  for (const id of LANDING_SECTIONS) {
    await expect(page.locator(`#${id}`)).toHaveCount(1);
  }

  // Семь карточек участников, у каждой — кнопка входа.
  const cards = page.locator("#participants article");
  await expect(cards).toHaveCount(7);
  for (let i = 0; i < 7; i += 1) {
    await expect(cards.nth(i).locator("a")).toHaveCount(1);
  }
});

test("landing titles differ by locale (SEO)", async ({ page }) => {
  await page.goto("/ru", { waitUntil: "domcontentloaded" });
  const ru = await page.title();
  await page.goto("/sk", { waitUntil: "domcontentloaded" });
  const sk = await page.title();
  expect(ru).not.toBe(sk);
  expect(ru.length).toBeGreaterThan(10);
  expect(sk.length).toBeGreaterThan(10);
});

// Этап 5, часть «б»: полная карта энергии — своя страница, открытая всем, и
// выгрузка с неё. На пустой базе страница показывает объяснение, а не таблицу,
// поэтому проверяется заголовок и переключатель периода, а не строки.
test("energy map page opens and exports CSV", async ({ page, request }) => {
  const response = await page.goto("/ru/energy-map", {
    waitUntil: "domcontentloaded",
  });
  expect(response?.status()).toBe(200);
  await expect(page.locator("h1")).toHaveCount(1);
  // Три периода: сутки, неделя, месяц.
  await expect(page.locator('a[href*="/energy-map?period="]')).toHaveCount(3);

  const csv = await request.get("/api/v1/energy-map?period=7&format=csv");
  expect(csv.status()).toBe(200);
  expect(csv.headers()["content-type"]).toContain("text/csv");
  expect(await csv.text()).toContain("surplus_kwh");
});
