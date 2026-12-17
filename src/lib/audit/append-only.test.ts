// Журналы только дописываются — ред. 7 §5.
//
// Ни в админке, ни в /api, ни в /v1 нет правки и удаления строк `LoginEvent`,
// `AdminAuditLog` и `AuditLog`: иначе администратор стирает собственный след.
// Единственное удаление — уборка журнала входов старше 180 дней, и зовёт её
// только воркер. Утверждение о всём дереве, поэтому и проверка — обходом
// исходников, тем же приёмом, что `localhost-trust.test.ts`. То же самое база
// держит и сама — триггерами миграции 20261216160000 (решение владельца 17.12);
// их текст сверяет предпоследний тест.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { TEST_DATABASES } from "@/lib/testing/test-env-guard";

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
    // С ревью 7b (Б11) уборка — одним сырым DELETE пачками по времени базы.
    const text = readFileSync(join(ROOT, "src/lib/audit/login-events.ts"), "utf8");
    expect([...text.matchAll(WRITE_OVER)]).toEqual([]);
    const deletes = [...text.matchAll(RAW_SQL)].map((m) => m[0].replace(/\s+/g, " "));
    expect(deletes).toEqual(['DELETE FROM "LoginEvent"']);
    expect(text).toMatch(/LOGIN_EVENT_KEEP_DAYS = 180/);
    expect(text).toMatch(/"at" < \(now\(\) AT TIME ZONE 'UTC'\) - make_interval\(days => \$\{LOGIN_EVENT_KEEP_DAYS\}::int\)/);
  });

  it("в самой базе: CHECK и триггеры в миграции, исключение — только poolwatt_test (решения владельца 17.12, а и б)", () => {
    const sql = readFileSync(
      join(ROOT, "prisma/migrations/20261216160000_login_and_admin_journals/migration.sql"),
      "utf8",
    ).replace(/\s+/g, " ");
    // а) без учётки — только скрипт.
    expect(sql).toContain(
      `ADD CONSTRAINT "AdminAuditLog_actor_or_script" CHECK ("actorId" IS NOT NULL OR "actorLabel" LIKE 'script:%');`,
    );
    // б) правка, удаление и TRUNCATE — на каждой из трёх таблиц.
    for (const table of ["AuditLog", "AdminAuditLog", "LoginEvent"]) {
      expect(sql, table).toContain(
        `BEFORE UPDATE OR DELETE ON "${table}" FOR EACH ROW EXECUTE FUNCTION "journal_append_only"();`,
      );
      expect(sql, table).toContain(
        `BEFORE TRUNCATE ON "${table}" FOR EACH STATEMENT EXECUTE FUNCTION "journal_append_only"();`,
      );
    }
    // Срок в триггере — тот же, что у уборки.
    const keep = readFileSync(join(ROOT, "src/lib/audit/login-events.ts"), "utf8").match(
      /LOGIN_EVENT_KEEP_DAYS = (\d+)/,
    )?.[1];
    expect(keep).toBe("180");
    expect(sql).toContain(`IF OLD."at" < (now() AT TIME ZONE 'UTC') - make_interval(days => ${keep}) THEN RETURN OLD;`);
    expect(sql).toContain(`IF TG_LEVEL = 'ROW' AND TG_OP = 'DELETE' AND TG_TABLE_NAME = 'LoginEvent' THEN`);
    // Исключение одно и совпадает с белым списком сторожа тестов.
    expect(TEST_DATABASES).toEqual(["poolwatt_test"]);
    expect(sql.match(/current_database\(\)/g)).toHaveLength(1);
    expect(sql).toContain(`IF current_database() = '${TEST_DATABASES[0]}' THEN RETURN COALESCE(NEW, OLD); END IF;`);
    expect(sql).toMatch(/RAISE EXCEPTION .* USING ERRCODE = 'insufficient_privilege';/);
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
