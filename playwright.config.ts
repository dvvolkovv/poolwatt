import { defineConfig, devices } from "@playwright/test";
import { config as loadEnv } from "dotenv";

// Тесты ходят в базу напрямую и теперь ещё и запечатывают секреты второго
// фактора §47 — для этого нужен `API_KEY_ENC_KEY`. Playwright сам `.env.local`
// не читает, поэтому пара файлов загружается здесь, как в `bot/config.ts`.
loadEnv({ path: ".env" });
loadEnv({ path: ".env.local", override: true });

// Импорт после загрузки файлов: `env.ts` читает окружение при разборе модуля.
// Адрес сборки, база и пароль фикстур приходят только снаружи — пункт 1
// дополнения к поручению PLWT от 2026-12-16; без них globalSetup не даст
// прогону начаться.
const { E2E_BASE_URL, E2E_DATABASE_URL } = require("./tests/e2e/env") as typeof import(
  "./tests/e2e/env"
);

// Тесты зовут и службы сайта (`mintToken`, `hashPassword`, `beginEnrolment`), а
// те ходят в базу через общий клиент `@/lib/prisma`, который читает
// `DATABASE_URL`. Без этой строки фикстура ложилась бы в базу прогона, а
// второй фактор ей заводился бы в боевой — на этом и поймались 2026-12-16.
// Конфиг грузится в каждом рабочем процессе Playwright, поэтому место ему
// здесь, а не в globalSetup: тот живёт в своём процессе.
if (E2E_DATABASE_URL) process.env.DATABASE_URL = E2E_DATABASE_URL;

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 30_000,
  expect: { timeout: 10_000 },
  retries: 1,
  fullyParallel: true,
  reporter: [
    ["list"],
    ["html", { open: "never", outputFolder: "playwright-report" }],
  ],
  globalSetup: "./tests/e2e/global-setup.ts",
  use: {
    // Адрес сборки без умолчания: см. заголовок tests/e2e/env.ts.
    baseURL: E2E_BASE_URL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    actionTimeout: 10_000,
    navigationTimeout: 20_000,
  },
  projects: [
    {
      // System Google Chrome (channel: "chrome"). Bundled chromium would be
      // cleaner, but Playwright 1.60.0 has no chromium binary for Ubuntu 26.04
      // ("resolute") yet — see CLAUDE.md gotcha.
      name: "chromium",
      use: { ...devices["Desktop Chrome"], channel: "chrome" },
      testIgnore: /\.mobile\.spec\.ts$/,
    },
    {
      // §22 is a phone screen: on a desktop viewport the bottom bar and the
      // safe-area padding never come into play.
      name: "mobile",
      use: { ...devices["Pixel 7"], channel: "chrome" },
      testMatch: /\.mobile\.spec\.ts$/,
    },
  ],
});
