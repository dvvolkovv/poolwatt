// Сторож на всё дерево браузерных тестов — пункт 1 дополнения к поручению
// PLWT от 2026-12-16.
//
// Поводом был не стиль, а случай: браузерный тест по умолчанию смотрел на
// `https://poolwatt.com` и на боевую `DATABASE_URL`, поэтому обычный прогон
// заводил в боевой базе сотрудника с паролем из публичного репозитория. Пароль
// потом пришлось гасить задним числом (`scripts/lock-e2e-fixture-logins.ts`).
//
// Правило отсюда одно: адрес сборки, база и пароли называются снаружи, и
// назвать боевые можно только намеренно. Значение по умолчанию — это и есть
// «ненамеренно», поэтому запрещено именно оно, а не упоминание узла в
// комментарии. Единственный файл, которому положено знать имена переменных и
// заглушки, — `tests/e2e/env.ts`.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const ROOT = join(process.cwd(), "tests", "e2e");

/** Тот самый единственный файл. */
const ENV_MODULE = "env.ts";

type Rule = { what: string; re: RegExp };

const RULES: Rule[] = [
  {
    what: "умолчание для значения из окружения",
    re: /process\.env\.[A-Za-z_0-9]+\s*(\?\?|\|\|)\s*["'`]/,
  },
  { what: "свой PrismaClient вместо e2ePrisma()", re: /new\s+PrismaClient\s*\(/ },
  { what: "обращение к боевой DATABASE_URL", re: /process\.env\.DATABASE_URL/ },
  {
    what: "пароль строкой в коде",
    re: /\b(password|newPassword|currentPassword|passwordHash)\s*:\s*["'`]/,
  },
  {
    // Та же беда через заднюю дверь: не `password: "…"`, а
    // `const PASSWORD = "…"`. Так она и нашлась — уже после первой правки.
    what: "пароль строкой в имени переменной",
    re: /[A-Za-z_]*(PASSWORD|Password|password)[A-Za-z_]*\s*=\s*["'`]/,
  },
  { what: "пароль фикстур Pass1234", re: /Pass1234/ },
  { what: "переход по абсолютному адресу", re: /\.goto\(\s*["'`]https?:\/\// },
  { what: "боевой узел в коде", re: /poolwatt\.com/ },
];

function treeFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...treeFiles(full));
      continue;
    }
    if (/\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

/**
 * Комментарии из проверки убраны намеренно: в них и объясняют, почему боевой
 * узел и боевая база здесь под запретом, — называя их. Запрещён код.
 */
function code(text: string): string {
  return text
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .split("\n")
    .map((line) => line.replace(/(^|[^:])\/\/.*$/, "$1"))
    .join("\n");
}

function relPath(file: string): string {
  return relative(ROOT, file).split("\\").join("/");
}

describe("браузерные тесты не знают ни боевого адреса, ни боевой базы, ни паролей", () => {
  const files = treeFiles(ROOT);

  it("дерево тестов на месте", () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.map(relPath)).toContain(ENV_MODULE);
  });

  for (const rule of RULES) {
    it(`нигде, кроме ${ENV_MODULE}: ${rule.what}`, () => {
      const offenders = files
        .filter((file) => relPath(file) !== ENV_MODULE)
        .filter((file) => rule.re.test(code(readFileSync(file, "utf8"))))
        .map(relPath)
        .sort();

      expect(offenders).toEqual([]);
    });
  }

  // Службы сайта, которые зовут тесты, ходят в базу своим клиентом по
  // `DATABASE_URL`. Значит, одной только базы прогона в `e2ePrisma()` мало:
  // процесс прогона целиком должен смотреть в неё же.
  it("конфиг Playwright переводит DATABASE_URL на базу прогона", () => {
    const config = readFileSync(join(process.cwd(), "playwright.config.ts"), "utf8");
    expect(code(config)).toMatch(/process\.env\.DATABASE_URL\s*=\s*E2E_DATABASE_URL/);
  });

  it("сам env.ts не подставляет ни боевой узел, ни боевую базу", () => {
    const env = code(readFileSync(join(ROOT, ENV_MODULE), "utf8"));
    expect(env).not.toMatch(/poolwatt\.com/);
    expect(env).not.toMatch(/process\.env\.DATABASE_URL/);
    expect(env).not.toMatch(/Pass1234/);
  });
});

// Второй сторож — о поведении, а не о тексте: прогон без названного окружения
// не начинается вовсе. Раньше это проверялось по одному файлу
// (`src/lib/plwt/e2e-password-from-env.test.ts`, теперь удалён), но правило
// касается всего дерева, и проверять его надо там, где оно и действует — в
// `globalSetup` Playwright.
describe("прогон без названного окружения не начинается", () => {
  const NAMES = ["E2E_DATABASE_URL", "PUBLIC_BASE_URL", "BASE_URL", "E2E_PASSWORD"];

  async function setupWith(env: Record<string, string | undefined>) {
    vi.resetModules();
    for (const name of NAMES) vi.stubEnv(name, env[name] ?? "");
    const { default: globalSetup } = await import("../../../tests/e2e/global-setup");
    return globalSetup;
  }

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("без всех трёх — отказ, и в нём названо, чего не хватает", async () => {
    const globalSetup = await setupWith({});
    expect(() => globalSetup()).toThrow(/E2E_DATABASE_URL/);
    expect(() => globalSetup()).toThrow(/PUBLIC_BASE_URL/);
    expect(() => globalSetup()).toThrow(/E2E_PASSWORD/);
  });

  it("пустая строка — это «не задано», а не «задано пустым»", async () => {
    const globalSetup = await setupWith({
      E2E_DATABASE_URL: "postgresql://localhost/poolwatt_test",
      PUBLIC_BASE_URL: "   ",
      E2E_PASSWORD: "whatever-1",
    });
    expect(() => globalSetup()).toThrow(/PUBLIC_BASE_URL/);
  });

  it("названы все три — прогон начинается", async () => {
    const globalSetup = await setupWith({
      E2E_DATABASE_URL: "postgresql://localhost/poolwatt_test",
      PUBLIC_BASE_URL: "http://127.0.0.1:3002",
      E2E_PASSWORD: "whatever-1",
    });
    expect(() => globalSetup()).not.toThrow();
  });

  it("Prisma прогона смотрит в названную базу, а не в DATABASE_URL", async () => {
    vi.resetModules();
    for (const name of NAMES) vi.stubEnv(name, "");
    vi.stubEnv("E2E_DATABASE_URL", "postgresql://localhost/poolwatt_test");
    const env = await import("../../../tests/e2e/env");
    expect(env.E2E_DATABASE_URL).toBe("postgresql://localhost/poolwatt_test");
    // Адрес без окружения — заведомо недоступный порт, а не боевой сайт.
    expect(env.E2E_BASE_URL).toMatch(/^http:\/\/127\.0\.0\.1:9$/);
  });
});
