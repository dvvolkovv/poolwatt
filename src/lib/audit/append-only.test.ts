// Журналы только дописываются — ред. 7 §5.
//
// Ни в админке, ни в /api, ни в /v1 нет правки и удаления строк `LoginEvent`,
// `AdminAuditLog` и `AuditLog`: иначе администратор стирает собственный след.
// Единственное удаление — уборка журнала входов старше 180 дней, и зовёт её
// только воркер. Утверждение о всём дереве, поэтому и проверка — обходом
// исходников, тем же приёмом, что `localhost-trust.test.ts`.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const TREES = ["src", "bot", "worker", "scripts", "realtime"];

/** Правка или удаление строк журнала через Prisma. */
const WRITE_OVER =
  /\b(auditLog|adminAuditLog|loginEvent)\s*\.\s*(update|updateMany|delete|deleteMany|upsert)\s*\(/g;
/** То же сырым SQL. */
const RAW_SQL = /\b(UPDATE|DELETE\s+FROM|TRUNCATE)\s+"?(AuditLog|AdminAuditLog|LoginEvent)"?/gi;

/**
 * Где удаление разрешено — и почему.
 *  - `lib/audit/login-events.ts` — `purgeLoginEvents`, уборка старше 180 дней;
 *    кто её зовёт, проверяет второй тест ниже.
 *  - `scripts/load-matching.ts` — нагрузочный прогон только по репетиционной
 *    базе; убирает строки, которые сам же завёл под своим префиксом.
 */
const ALLOWED = new Set(["src/lib/audit/login-events.ts", "scripts/load-matching.ts"]);

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry.startsWith(".")) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...sourceFiles(full));
      continue;
    }
    if (!/\.(ts|tsx)$/.test(entry)) continue;
    // Тесты убирают за собой в репетиционной базе — это не дверь сайта.
    if (/\.test\.(ts|tsx)$/.test(entry) || full.includes("__fixtures__")) continue;
    out.push(full);
  }
  return out;
}

const files = TREES.flatMap((tree) => {
  try {
    return sourceFiles(join(ROOT, tree));
  } catch {
    return [];
  }
});
const rel = (file: string) => relative(ROOT, file).split("\\").join("/");

describe("журналы только дописываются", () => {
  it("ни один маршрут, действие, скрипт или служба не правит и не удаляет строки журналов", () => {
    const offenders: string[] = [];
    for (const file of files) {
      const name = rel(file);
      if (ALLOWED.has(name)) continue;
      const text = readFileSync(file, "utf8");
      for (const m of text.matchAll(WRITE_OVER)) offenders.push(`${name}: ${m[0]}`);
      for (const m of text.matchAll(RAW_SQL)) offenders.push(`${name}: ${m[0]}`);
    }
    expect(offenders).toEqual([]);
  });

  it("уборку журнала входов зовёт только воркер", () => {
    const callers = files
      .filter((file) => /\bpurgeLoginEvents\b/.test(readFileSync(file, "utf8")))
      .map(rel)
      .sort();
    expect(callers).toEqual(["src/lib/audit/login-events.ts", "worker/index.ts"]);
  });

  it("в разрешённом месте удаляется только старше 180 дней", () => {
    const text = readFileSync(join(ROOT, "src/lib/audit/login-events.ts"), "utf8");
    const deletes = [...text.matchAll(WRITE_OVER)].map((m) => m[0].replace(/\s+/g, ""));
    expect(deletes).toEqual(["loginEvent.deleteMany("]);
    expect(text).toMatch(/LOGIN_EVENT_KEEP_DAYS = 180/);
    expect(text).toMatch(/where: \{ at: \{ lt: cutoff \} \}/);
  });

  it("страница «Журнал» только читает", () => {
    const dir = join(ROOT, "src/app/[locale]/admin/journal");
    for (const entry of readdirSync(dir)) {
      const text = readFileSync(join(dir, entry), "utf8");
      expect(text, entry).not.toMatch(/"use server"/);
      expect(text, entry).not.toMatch(/\.(create|update|delete|upsert)\w*\s*\(/);
    }
  });
});
