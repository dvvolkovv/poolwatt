// Скрипты с базой грузят .env.local сами — долг после выкладки 7b (17.12, 05:14:
// restart-bot.ts упал «Environment variable not found: DATABASE_URL»).
//
// Сторож по тексту: каждый scripts/*.ts, который ходит в базу, первым импортом
// подключает scripts/load-env.ts — или грузит окружение сам и стоит в списке ниже с
// причиной. А load-env.ts ничего не переписывает: оболочка сильнее файлов, иначе
// `DATABASE_URL=…/poolwatt_test tsx scripts/seed.ts` ушёл бы в боевую базу.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SCRIPTS = join(process.cwd(), "scripts");
const USES_DATABASE = /@prisma\/client|\/lib\/prisma["']/;

/** Грузят окружение сами — и почему. */
const OWN_LOADER: Record<string, string> = {
  // Своя логика: адрес из оболочки сохраняется поверх обоих файлов (репетиционная база).
  "load-matching.ts": "shellDatabaseUrl",
  // Пара .env / .env.local до первого обращения к базе.
  "seed-plwt-test-point.ts": 'loadDotenv({ path: ".env.local"',
};

/**
 * Нарочно БЕЗ .env.local — и почему (dex-03 17.12 05:33). Такой скрипт без
 * DATABASE_URL в оболочке падает, а не уходит молча в боевую базу.
 */
const NO_ENV: Record<string, string> = {
  // Наполняет таблицы; запускают и по репетиционной базе — боевая только явным адресом.
  "seed.ts": "пишет в базу; без DATABASE_URL в оболочке должен падать",
};

const scripts = readdirSync(SCRIPTS)
  .filter((name) => name.endsWith(".ts") && name !== "load-env.ts")
  .map((name) => ({ name, text: readFileSync(join(SCRIPTS, name), "utf8") }));

describe("скрипты с базой получают .env.local", () => {
  it("скрипты из NO_ENV не грузят ни load-env, ни dotenv: без адреса в оболочке — отказ, а не боевая база", () => {
    for (const name of Object.keys(NO_ENV)) {
      const text = scripts.find((s) => s.name === name)?.text;
      expect(text, name).toBeDefined();
      expect(text, name).not.toMatch(/load-env|dotenv|loadDotenv/);
    }
  });

  it("каждый скрипт с базой первым импортом подключает load-env — или грузит окружение сам", () => {
    const missing = scripts
      .filter((s) => USES_DATABASE.test(s.text))
      .filter((s) => !NO_ENV[s.name])
      .filter((s) => {
        if (OWN_LOADER[s.name]) return !s.text.includes(OWN_LOADER[s.name]);
        const firstImport = s.text.split("\n").find((line) => line.startsWith("import "));
        return !firstImport?.startsWith('import "./load-env";');
      })
      .map((s) => s.name);
    expect(missing).toEqual([]);
  });

  it("сторож не слеп: скриптов с базой больше, чем исключений", () => {
    const withDb = scripts.filter((s) => USES_DATABASE.test(s.text)).map((s) => s.name);
    expect(withDb).toEqual(expect.arrayContaining(["restart-bot.ts", "block-account.ts", "grant-admin.ts"]));
    expect(withDb.length).toBeGreaterThan(Object.keys(OWN_LOADER).length + Object.keys(NO_ENV).length);
  });

  it("load-env: сначала .env.local, потом .env, и ни один файл ничего не переписывает", () => {
    const text = readFileSync(join(SCRIPTS, "load-env.ts"), "utf8");
    const code = text
      .split("\n")
      .filter((line) => !line.trim().startsWith("//"))
      .join("\n");
    expect(code).not.toMatch(/override/);
    const local = code.indexOf('path: ".env.local"');
    const base = code.indexOf('path: ".env"');
    expect(local).toBeGreaterThan(-1);
    expect(base).toBeGreaterThan(local);
  });
});
