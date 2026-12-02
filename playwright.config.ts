import { defineConfig, devices } from "@playwright/test";
import { config as loadEnv } from "dotenv";

// Тесты ходят в базу напрямую и теперь ещё и запечатывают секреты второго
// фактора §47 — для этого нужен `API_KEY_ENC_KEY`. Playwright сам `.env.local`
// не читает, поэтому пара файлов загружается здесь, как в `bot/config.ts`.
loadEnv({ path: ".env" });
loadEnv({ path: ".env.local", override: true });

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
  use: {
    // PM2-managed `poolwatt-web` listens on :3000 in prod; override with
    // BASE_URL when targeting a remote env.
    baseURL: process.env.BASE_URL ?? "http://localhost:3000",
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
