// Сторож окружения тестов — патч по ревью 7b (dex-53, 16.12, пункт А1) и слово
// dex-03 16:25 о сети.
//
// `vitest.config.ts` подмешивает `.env` и `.env.local` в окружение прогона. На
// сервере в `.env.local` — боевая база `poolwatt`, общий с сайтом Redis и брокер
// MQTT, ключи OpenAI, Resend и бота. Сто сорок с лишним тестовых файлов ходят в
// базу общим клиентом `@/lib/prisma` без подмены, а `tts-bilingual` при ключе
// в окружении зовёт OpenAI по-настоящему. Значит, полный прогон без сторожа —
// это запись и удаление строк в боевой базе и платные вызовы чужих служб.
//
// Поэтому до первого теста:
// - база годится одна — `poolwatt_test`, по имени после разбора адреса, а не по
//   подстроке. Иначе адрес заменяется заведомо мёртвым (отказ наследуют и
//   дочерние `tsx scripts/…`, и прямой `new PrismaClient()`), а общий клиент
//   `@/lib/prisma` — заглушкой, которая на первом же обращении бросает понятную
//   строку, ещё до подключения;
// - без явного `POOLWATT_TESTS_NETWORK=1` (только из окружения оболочки —
//   vitest.config.ts снимает его из загруженных файлов) ключи внешних служб
//   убираются из окружения, адреса Redis и MQTT — всегда мёртвые (без адреса
//   src/lib/redis.ts сам идёт на 127.0.0.1:6379, а это боевая шина), и `fetch`
//   отказывает целиком, петля тоже: за ней nginx с боевым сайтом и все службы.
// - повторная загрузка `.env.local` (bot/config.ts, realtime, скрипты) сторож не
//   снимает: `dotenv` в тестах подменён в src/test-setup.ts.

/** Репетиционные базы — по имени. Понадобится вторая — добавить её имя сюда. */
export const TEST_DATABASES: readonly string[] = ["poolwatt_test"];

/** Адрес, по которому не подключиться: порт 1 на петле. */
export const REFUSED_DATABASE_URL = "postgresql://refused:refused@127.0.0.1:1/refused_not_a_test_database";

export type DatabaseVerdict =
  | { ok: true; database: string }
  | { ok: false; database: string | null; reason: string };

/** Годится ли адрес базы для тестов. В причине — имя базы, но не адрес: в нём пароль. */
export function testDatabaseVerdict(url: string | undefined): DatabaseVerdict {
  if (!url) return { ok: false, database: null, reason: "DATABASE_URL не задан" };
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return { ok: false, database: null, reason: "DATABASE_URL не разбирается как адрес" };
  }
  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    return { ok: false, database: null, reason: `схема ${parsed.protocol} — не postgresql` };
  }
  let database: string;
  try {
    database = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  } catch {
    return { ok: false, database: null, reason: "имя базы в DATABASE_URL не разбирается" };
  }
  if (!TEST_DATABASES.includes(database)) {
    return {
      ok: false,
      database,
      reason: `база «${database}» — не репетиционная, годится только ${TEST_DATABASES.join(", ")}`,
    };
  }
  return { ok: true, database };
}

/**
 * Ключи, на которые не может отозваться заглушка: `await` спрашивает `then`,
 * vitest и печать — symbol-ключи и `asymmetricMatch`. На них — `undefined`, на
 * всё остальное — отказ.
 */
const INERT_KEYS = new Set(["then", "toJSON", "asymmetricMatch", "$$typeof", "nodeType", "constructor"]);

/** Общий клиент вместо настоящего: первое же обращение к базе — понятный отказ. */
export function refusingPrisma(message: string): unknown {
  return new Proxy(
    {},
    {
      get(_target, key) {
        if (typeof key === "symbol" || INERT_KEYS.has(key)) return undefined;
        throw new Error(message);
      },
    },
  );
}

type Env = Record<string, string | undefined>;
type Globals = Record<string, unknown>;

export function installTestDatabaseGuard(
  env: Env,
  globals: Globals,
  warn: (line: string) => void = console.warn,
): DatabaseVerdict {
  const verdict = testDatabaseVerdict(env.DATABASE_URL);
  if (verdict.ok) return verdict;
  const message =
    `test-setup: ${verdict.reason}. Тесты с базой — только с DATABASE_URL=…/${TEST_DATABASES[0]} ` +
    "(сторож src/lib/testing/test-env-guard.ts).";
  env.DATABASE_URL = REFUSED_DATABASE_URL;
  // src/lib/prisma.ts берёт globalThis.prisma первым — значит, заглушку.
  globals.prisma = refusingPrisma(message);
  warn(message);
  return verdict;
}

/** Флаг, без которого тесты в сеть не ходят. */
export const NETWORK_FLAG = "POOLWATT_TESTS_NETWORK";

/** Ключи внешних служб: без флага их в окружении прогона нет. */
export const EXTERNAL_CREDENTIALS: readonly string[] = [
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "RESEND_API_KEY",
  "SMTP_HOST",
  "SMTP_USER",
  "SMTP_PASS",
  "TELEGRAM_BOT_TOKEN",
  "ENTSOE_TOKEN",
  "WEATHER_API_KEY",
  "TALERID_CLIENT_SECRET",
  "GOOGLE_CLIENT_SECRET",
  "GITHUB_CLIENT_SECRET",
];

/**
 * Общие с сайтом службы на петле: на сервере это боевые Redis и брокер.
 * Глушатся всегда, а не только когда адрес задан: без адреса клиенты сами
 * идут на 127.0.0.1 со стандартным портом (dex-53 16:58, п. 1).
 */
export const SHARED_SERVICES: Readonly<Record<string, string>> = {
  REDIS_URL: "redis://127.0.0.1:1",
  MQTT_URL: "mqtt://127.0.0.1:1",
};

function hostOf(input: unknown): string {
  try {
    if (typeof input === "string") return new URL(input).host;
    if (input instanceof URL) return input.host;
    if (input && typeof input === "object" && "url" in input) return new URL(String((input as { url: unknown }).url)).host;
  } catch {
    return "адрес не разобран";
  }
  return "адрес не разобран";
}

export function installTestNetworkGuard(
  env: Env,
  globals: Globals,
  warn: (line: string) => void = console.warn,
): { removed: string[]; replaced: string[] } {
  if (env[NETWORK_FLAG] === "1") return { removed: [], replaced: [] };
  const removed = EXTERNAL_CREDENTIALS.filter((name) => env[name] !== undefined);
  for (const name of removed) delete env[name];
  const replaced = Object.keys(SHARED_SERVICES);
  for (const name of replaced) env[name] = SHARED_SERVICES[name];

  // fetch без флага — никуда, петля тоже (dex-53 16:58, п. 3). Тесты, которым
  // нужен ответ, подменяют fetch сами (vi.stubGlobal).
  if (typeof globals.fetch === "function") {
    globals.fetch = (input: unknown) =>
      Promise.reject(new Error(`test-setup: сеть закрыта — ${hostOf(input)}; нужен ${NETWORK_FLAG}=1`));
  }
  if (removed.length || replaced.length) {
    warn(
      `test-setup: без ${NETWORK_FLAG}=1 — убраны ключи (${removed.join(", ") || "—"}), ` +
        `заменены адреса общих служб (${replaced.join(", ") || "—"}).`,
    );
  }
  return { removed, replaced };
}
