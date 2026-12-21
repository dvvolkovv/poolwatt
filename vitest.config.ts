import { defineConfig } from "vitest/config";
import { resolve } from "path";
import { loadEnv } from "vite";

export default defineConfig(({ mode }) => {
  // Флаг сети — только из окружения оболочки, не из файлов (ревью 7b, dex-53
  // 16:58, п. 4): строка в .env.local не должна открывать тестам сеть.
  const shellNetworkFlag = process.env.POOLWATT_TESTS_NETWORK;
  // Load .env and .env.local so DATABASE_URL (in .env.local) is available
  // to integration tests that hit the real dev DB. Which database a test may
  // touch, and which services, decides src/test-setup.ts (test-env-guard).
  const env = loadEnv(mode, process.cwd(), "");
  delete env.POOLWATT_TESTS_NETWORK;
  Object.assign(process.env, env);
  if (shellNetworkFlag === "1") {
    console.warn("[vitest] POOLWATT_TESTS_NETWORK=1 — тесты ходят в сеть и к внешним службам");
  } else {
    delete process.env.POOLWATT_TESTS_NETWORK;
  }

  return {
    test: {
      environment: "node",
      setupFiles: ["./src/test-setup.ts"],
      // `--expose-gc` — ради одного сторожа: потоковый разбор каталога обязан
      // не держать тело в памяти, а проверить это можно только после
      // принудительной уборки мусора (`heapUsed` сам по себе говорит, насколько
      // V8 дал куче вырасти, а не сколько мы держим). Сторож —
      // `src/lib/emsp/oicp/json-stream.test.ts`.
      execArgv: ["--expose-gc"],
      clearMocks: true,
      // Nothing in a test run may post real mail: the box's own keys are in
      // this environment. `email.test.ts` turns it off for itself.
      env: { MAIL_STUB: "1" },
      exclude: ["**/node_modules/**", "**/dist/**", "**/.next/**", "tests/e2e/**"],
    },
    resolve: {
      alias: {
        "@": resolve(__dirname, "./src"),
      },
    },
  };
});
