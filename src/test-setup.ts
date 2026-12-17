// Global vitest setup: mock Next.js server-only modules that throw outside
// the Next.js runtime (revalidatePath, revalidateTag, headers, cookies, etc.)
import { vi } from "vitest";
import { installTestDatabaseGuard, installTestNetworkGuard } from "@/lib/testing/test-env-guard";

// Повторная загрузка .env.local при импорте (bot/config.ts, realtime/index.ts,
// скрипты, tts-bilingual) вернула бы боевые DATABASE_URL, REDIS_URL, MQTT_URL и
// ключи поверх сторожа. В тестах dotenv ничего не загружает (ревью 7b, dex-53
// 16:58, п. 2); разбор строк (`parse`) — настоящий.
vi.mock("dotenv", async (importOriginal) => {
  const real = await importOriginal<typeof import("dotenv")>();
  const config = () => ({ parsed: {} });
  return { ...real, config, default: { ...real, config } };
});
vi.mock("dotenv/config", () => ({}));

// Сторож окружения — до первого теста (ревью 7b, dex-53 16.12). vitest.config.ts
// подмешивает .env.local, а на сервере там боевая база, общие Redis и MQTT и
// ключи внешних служб. Тесты с базой — только на poolwatt_test, в сеть — только
// с POOLWATT_TESTS_NETWORK=1. Подробности — в самом стороже.
installTestNetworkGuard(process.env, globalThis as unknown as Record<string, unknown>);
installTestDatabaseGuard(process.env, globalThis as unknown as Record<string, unknown>);

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
  unstable_cache: vi.fn((fn: (...args: unknown[]) => unknown) => fn),
}));

vi.mock("next/headers", () => ({
  headers: vi.fn(() => new Map()),
  cookies: vi.fn(() => ({ get: vi.fn(), set: vi.fn(), delete: vi.fn() })),
}));
