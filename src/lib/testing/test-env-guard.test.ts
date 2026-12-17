// Сторож окружения тестов — патч по ревью 7b (dex-53, 16.12, А1) и слово dex-03
// о сети. Сам сторож базы не трогает и в сеть не ходит: здесь только чистые
// функции и подставные окружения.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { config as loadDotenv } from "dotenv";
import { describe, expect, it, vi } from "vitest";
import {
  EXTERNAL_CREDENTIALS,
  NETWORK_FLAG,
  REFUSED_DATABASE_URL,
  SHARED_SERVICES,
  TEST_DATABASES,
  installTestDatabaseGuard,
  installTestNetworkGuard,
  refusingPrisma,
  testDatabaseVerdict,
} from "./test-env-guard";

describe("какая база годится тестам", () => {
  it("годится ровно poolwatt_test — с паролем, портом и параметрами", () => {
    expect(TEST_DATABASES).toEqual(["poolwatt_test"]);
    expect(testDatabaseVerdict("postgresql://u:p@127.0.0.1:5432/poolwatt_test")).toEqual({
      ok: true,
      database: "poolwatt_test",
    });
    expect(testDatabaseVerdict("postgres://u:p@127.0.0.1/poolwatt_test?schema=public").ok).toBe(true);
  });

  it("боевая poolwatt, похожие имена и имя в параметрах — отказ", () => {
    for (const url of [
      "postgresql://u:p@127.0.0.1:5432/poolwatt",
      "postgresql://u:p@127.0.0.1:5432/poolwatt_test_evil",
      "postgresql://u:p@127.0.0.1:5432/x_test",
      "postgresql://u:p@127.0.0.1:5432/poolwatt?db=poolwatt_test",
      "x?db=poolwatt_test",
    ]) {
      expect(testDatabaseVerdict(url).ok, url).toBe(false);
    }
  });

  it("пустой адрес, мусор и чужая схема — отказ", () => {
    for (const url of [undefined, "", "мусор", "mysql://u:p@h/poolwatt_test", "file:./dev.db"]) {
      expect(testDatabaseVerdict(url).ok, String(url)).toBe(false);
    }
  });

  it("в причине имя базы есть, а пароля нет", () => {
    const verdict = testDatabaseVerdict("postgresql://poolwatt:s3cr3t-pass@127.0.0.1:5432/poolwatt");
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) {
      expect(verdict.reason).toContain("poolwatt");
      expect(verdict.reason).not.toContain("s3cr3t");
    }
  });
});

describe("сторож базы", () => {
  it("на не репетиционной базе: адрес мёртвый, клиент — заглушка, одна строка предупреждения", () => {
    const env: Record<string, string | undefined> = { DATABASE_URL: "postgresql://u:s3cr3t@127.0.0.1/poolwatt" };
    const globals: Record<string, unknown> = {};
    const warn = vi.fn();
    expect(installTestDatabaseGuard(env, globals, warn).ok).toBe(false);
    expect(env.DATABASE_URL).toBe(REFUSED_DATABASE_URL);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).not.toContain("s3cr3t");
    const prisma = globals.prisma as { user: unknown };
    expect(() => prisma.user).toThrow(/не репетиционная.*poolwatt_test/);
  });

  it("заглушку можно ждать и печатать — бросает только обращение к базе", async () => {
    const prisma = refusingPrisma("отказ") as Record<string, unknown>;
    expect(prisma.then).toBeUndefined();
    await expect(Promise.resolve(prisma)).resolves.toBe(prisma);
    expect(() => prisma.$transaction).toThrow("отказ");
    expect(() => prisma.auditLog).toThrow("отказ");
  });

  it("на poolwatt_test ничего не меняется", () => {
    const url = "postgresql://u:p@127.0.0.1:5432/poolwatt_test";
    const env: Record<string, string | undefined> = { DATABASE_URL: url };
    const globals: Record<string, unknown> = {};
    const warn = vi.fn();
    expect(installTestDatabaseGuard(env, globals, warn).ok).toBe(true);
    expect(env.DATABASE_URL).toBe(url);
    expect(globals).toEqual({});
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("сторож сети", () => {
  it("без флага: ключи внешних служб убраны, Redis и MQTT — мёртвые адреса", () => {
    const env: Record<string, string | undefined> = {
      OPENAI_API_KEY: "k",
      TELEGRAM_BOT_TOKEN: "t",
      RESEND_API_KEY: "r",
      REDIS_URL: "redis://127.0.0.1:6379",
      MQTT_URL: "mqtt://127.0.0.1:1883",
      NEXTAUTH_SECRET: "локальная подпись остаётся",
    };
    const result = installTestNetworkGuard(env, {}, vi.fn());
    for (const name of ["OPENAI_API_KEY", "TELEGRAM_BOT_TOKEN", "RESEND_API_KEY"]) {
      expect(env[name], name).toBeUndefined();
      expect(EXTERNAL_CREDENTIALS).toContain(name);
    }
    expect(result.removed.sort()).toEqual(["OPENAI_API_KEY", "RESEND_API_KEY", "TELEGRAM_BOT_TOKEN"]);
    expect(env.REDIS_URL).toBe("redis://127.0.0.1:1");
    expect(env.MQTT_URL).toBe("mqtt://127.0.0.1:1");
    expect(env.NEXTAUTH_SECRET).toBe("локальная подпись остаётся");
  });

  it("Redis и MQTT глушатся и тогда, когда адреса не заданы: без адреса клиент идёт на 127.0.0.1:6379", () => {
    const env: Record<string, string | undefined> = {};
    const result = installTestNetworkGuard(env, {}, vi.fn());
    expect(result.replaced.sort()).toEqual(Object.keys(SHARED_SERVICES).sort());
    expect(env.REDIS_URL).toBe("redis://127.0.0.1:1");
    expect(env.MQTT_URL).toBe("mqtt://127.0.0.1:1");
  });

  it("без флага fetch закрыт целиком — наружу, к nginx на петле и к любому локальному порту", async () => {
    const original = vi.fn(async () => "ответ");
    const globals: Record<string, unknown> = { fetch: original };
    installTestNetworkGuard({}, globals, vi.fn());
    const guarded = globals.fetch as (input: unknown) => Promise<unknown>;
    await expect(guarded("https://api.openai.com/v1/x")).rejects.toThrow(/сеть закрыта.*api\.openai\.com/);
    for (const url of ["http://127.0.0.1/", "https://127.0.0.1/", "http://127.0.0.1:3000/", "http://[::1]:45678/"]) {
      await expect(guarded(url), url).rejects.toThrow(/сеть закрыта/);
    }
    await expect(guarded({ url: "http://localhost:5432/" })).rejects.toThrow(/сеть закрыта/);
    expect(original).not.toHaveBeenCalled();
  });

  it(`с ${NETWORK_FLAG}=1 ничего не трогается`, () => {
    const fetch = vi.fn();
    const env: Record<string, string | undefined> = { [NETWORK_FLAG]: "1", OPENAI_API_KEY: "k" };
    const globals: Record<string, unknown> = { fetch };
    installTestNetworkGuard(env, globals, vi.fn());
    expect(env.OPENAI_API_KEY).toBe("k");
    expect(globals.fetch).toBe(fetch);
  });
});

describe("сторож стоит в этом самом прогоне (src/test-setup.ts)", () => {
  it("DATABASE_URL — либо poolwatt_test, либо мёртвый адрес", () => {
    const url = process.env.DATABASE_URL;
    expect(url === REFUSED_DATABASE_URL || testDatabaseVerdict(url).ok).toBe(true);
  });

  it(`без ${NETWORK_FLAG}=1 ключа OpenAI в окружении нет`, () => {
    if (process.env[NETWORK_FLAG] === "1") return;
    expect(process.env.OPENAI_API_KEY).toBeUndefined();
  });
});

describe("повторная загрузка .env.local сторож не снимает (dex-53 16:58, п. 2)", () => {
  it("dotenv в тестах ничего не загружает, даже с override", () => {
    const before = process.env.DATABASE_URL;
    const result = loadDotenv({ path: ".env.local", override: true });
    expect(result.parsed).toEqual({});
    expect(process.env.DATABASE_URL).toBe(before);
  });

  it("импорт bot/config.ts (он грузит .env.local) не возвращает боевых адресов и ключей", async () => {
    const before = { db: process.env.DATABASE_URL, redis: process.env.REDIS_URL, key: process.env.OPENAI_API_KEY };
    await import("../../../bot/config");
    expect(process.env.DATABASE_URL).toBe(before.db);
    expect(process.env.REDIS_URL).toBe(before.redis);
    expect(process.env.OPENAI_API_KEY).toBe(before.key);
  });
});

describe("флаг сети — только из оболочки (dex-53 16:58, п. 4)", () => {
  const config = readFileSync(join(process.cwd(), "vitest.config.ts"), "utf8");

  it("флаг запоминается до loadEnv и снимается из загруженного до Object.assign", () => {
    const flag = config.indexOf("const shellNetworkFlag = process.env.POOLWATT_TESTS_NETWORK");
    const load = config.indexOf("loadEnv(mode");
    const drop = config.indexOf("delete env.POOLWATT_TESTS_NETWORK");
    const assign = config.indexOf("Object.assign(process.env, env)");
    expect(flag).toBeGreaterThan(-1);
    expect(load).toBeGreaterThan(flag);
    expect(drop).toBeGreaterThan(load);
    expect(assign).toBeGreaterThan(drop);
  });

  it("включённый флаг печатается строкой", () => {
    expect(config).toMatch(/POOLWATT_TESTS_NETWORK=1 — тесты ходят в сеть/);
  });
});
