// Кто держит адрес клиента — ревью 7b (dex-53, 16.12), Б4; расширено 16:58, п. 5.
//
// `client-address.ts` читает заголовки прокси, и сторож `localhost-trust.test.ts`
// пускает его к ним ровно потому, что адрес идёт только в журнал. Адрес отдают
// наружу три модуля: `client-address.ts`, `request-meta.ts` и `admin-log.ts`
// (поле `ip`). Чтобы адрес так и остался строкой журнала, а не правом:
// - импортировать эти модули можно только из списка ниже — любым видом
//   импорта: `from`, `import()`, `require()`; сторожу API оракула — никогда;
// - сравнивать адрес с петлёй («127.…», «::1», «localhost») можно только там,
//   где это и есть работа: oracle-auth.ts (права), client-address.ts (журнал)
//   и webauthn/relying-party.ts (имя хоста сайта, а не адрес клиента).

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const TREES = ["src", "scripts", "bot", "worker", "realtime"];

function sourceFiles(dir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    if (name === "node_modules" || name.startsWith(".")) return [];
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx|js|mjs|cjs)$/.test(name) ? [path] : [];
  });
}

const files = TREES.flatMap((tree) => sourceFiles(join(ROOT, tree))).map((file) => ({
  rel: relative(ROOT, file).split("\\").join("/"),
  text: readFileSync(file, "utf8"),
}));
const isTest = (rel: string) => /\.test\.(ts|tsx)$/.test(rel);

/** Любой вид импорта модуля по имени: from, import(), require(). */
function importsModule(text: string, module: string): boolean {
  const target = String.raw`(?:@\/lib\/audit\/${module}|(?:\.{1,2}\/)+(?:[^"'\s]*\/)?${module}|\.\.\/src\/lib\/audit\/${module})`;
  const re = new RegExp(String.raw`(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*)["']${target}(?:\.ts)?["']`);
  return re.test(text);
}

const AUDIT = /^src\/lib\/audit\/[^/]+\.ts$/;
const ALLOWED: Record<string, RegExp[]> = {
  "client-address": [
    AUDIT,
    /^src\/lib\/two-factor\/sign-in\.ts$/,
    /^src\/lib\/auth\.ts$/,
    /^src\/lib\/account-state\/session-token\.ts$/,
    // Задание 20261219T1213Z-f57f11: адрес — только ключ предела запросов хода
    // сессии PLWT. Предел лишь отказывает (429), прав адрес не даёт.
    /^src\/lib\/plwt\/progress\.ts$/,
  ],
  "request-meta": [AUDIT, /^src\/lib\/auth\.ts$/, /^src\/lib\/account-state\/session-token\.ts$/],
  "admin-log": [
    AUDIT,
    /^src\/app\/\[locale\]\/admin\//,
    /^src\/app\/api\/v1\/admin\//,
    /^src\/app\/api\/v1\/listing-applications\/\[id\]\/decision\/route\.ts$/,
    /^scripts\/[^/]+\.ts$/,
  ],
};

describe("модули с адресом клиента импортируют только журналы, вход и админка", () => {
  for (const [module, allowed] of Object.entries(ALLOWED)) {
    const importers = files.filter((f) => !isTest(f.rel) && importsModule(f.text, module)).map((f) => f.rel);

    it(`${module}: никто сверх списка`, () => {
      expect(importers.filter((rel) => !allowed.some((re) => re.test(rel)))).toEqual([]);
    });

    it(`${module}: сторож API оракула — никогда`, () => {
      expect(importers).not.toContain("src/lib/plwt/oracle-auth.ts");
    });
  }

  it("сторож видит все три вида импорта", () => {
    expect(importsModule('import { x } from "@/lib/audit/request-meta";', "request-meta")).toBe(true);
    expect(importsModule('const m = await import("./admin-log");', "admin-log")).toBe(true);
    expect(importsModule('const m = require("../src/lib/audit/client-address");', "client-address")).toBe(true);
    expect(importsModule('import { x } from "@/lib/audit/request-metadata";', "request-meta")).toBe(false);
  });

  it("сторож не ослеп: импортёры есть", () => {
    const signIn = files.find((f) => f.rel === "src/lib/two-factor/sign-in.ts");
    expect(signIn && importsModule(signIn.text, "client-address")).toBe(true);
  });

  it("в oracle-auth.ts адреса журнала нет ни в каком виде", () => {
    const oracle = files.find((f) => f.rel === "src/lib/plwt/oracle-auth.ts");
    expect(oracle?.text).not.toMatch(/client-address|request-meta|admin-log|requestClientAddress|requestMeta/);
  });
});

describe("адрес сравнивают с петлёй только там, где это работа", () => {
  const LOOPBACK_COMPARE =
    /(?:===|!==|==|!=)\s*["'](?:127\.\d+\.\d+\.\d+|::1|localhost)["']|["'](?:127\.\d+\.\d+\.\d+|::1|localhost)["']\s*(?:===|!==|==|!=)|startsWith\(\s*["']127\.|\bisLoopback\s*\(/;
  const PLACES = new Set([
    "src/lib/plwt/oracle-auth.ts",
    "src/lib/audit/client-address.ts",
    "src/lib/webauthn/relying-party.ts",
    // Нагрузочная проба шлюза: сравнение запрещает **исходящий** адрес, а не
    // раздаёт права входящему. Проба по чужому адресу отказывает — ровно
    // обратное тому, от чего бережёт этот сторож (декабрьский прогон по
    // боевому адресу завёл в боевой базе живые фикстуры).
    "scripts/load-roaming.ts",
  ]);

  it("нигде больше", () => {
    const offenders = files
      .filter((f) => !isTest(f.rel) && !PLACES.has(f.rel) && LOOPBACK_COMPARE.test(f.text))
      .map((f) => f.rel);
    expect(offenders).toEqual([]);
  });

  it("сторож не слеп", () => {
    expect(LOOPBACK_COMPARE.test('if (ip === "127.0.0.1") allow();')).toBe(true);
    expect(LOOPBACK_COMPARE.test('if (meta.ip.startsWith("127.")) allow();')).toBe(true);
    expect(LOOPBACK_COMPARE.test('const url = "http://127.0.0.1:3000";')).toBe(false);
  });
});
