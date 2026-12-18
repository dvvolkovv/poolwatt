// Сторож журнала администраторов — ред. 7 §2.
//
// Утверждение «каждое действие с правом ADMIN оставляет строку в журнале» —
// о всём сайте, а не об одном файле, поэтому проверяется обходом исходников,
// как `plwt/localhost-trust.test.ts`. Таблица `AdminAuditLog` пустовала с
// самого переноса из trientes именно потому, что такого сторожа не было: новое
// действие админки писалось, проходило тесты и молча ничего не журналировало.
//
// Проверка текстовая и намеренно грубая: в каждой экспортируемой функции
// админского файла должен стоять вызов `recordAdminAction(` или — где действие
// сделал сервис без транзакции наружу — `recordAdminActionOrLog(` (ревью 7b,
// Б3). Что вызов стоит после удачного действия, а не до, — дело ревью и тестов
// самих действий.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
/** Вызов записи журнала: строгий (в транзакции) или без исключения (после сервиса). */
const RECORDS = /\brecordAdminAction(OrLog)?\(/;
const APP = join(ROOT, "src/app");
const ADMIN_PAGES = join(APP, "[locale]/admin");
const ADMIN_API = join(APP, "api/v1/admin");
const SCRIPTS = join(ROOT, "scripts");

const USE_SERVER = /^\s*["']use server["'];?/m;
const OPERATOR_CALL = /\boperatorUser\(/;
const ROLE_ADMIN = /role\s*[!=]==\s*["']ADMIN["']/;
const MUTATING_HANDLER = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Файлы вне `/admin` и `/v1/admin`, где решение принимает только оператор.
 * Сторож находит их и сам — по вызову `operatorUser(`, — а этот список
 * нужен, чтобы исчезновение такого файла из находок тоже было заметно.
 */
const KNOWN_OPERATOR_ELSEWHERE = ["src/app/api/v1/listing-applications/[id]/decision/route.ts"];

/**
 * Файлы, где ADMIN только расширяет доступ владельца к его же объекту
 * («владелец или оператор»): действие принадлежит кабинету владельца, а не
 * админке. Админским действием в смысле ред. 7 их пока не считаем — это
 * отдельный вопрос владельцу. Список закрытый: новый файл со сравнением роли
 * с "ADMIN" валит тест, пока его не отнесут к одной из двух групп.
 */
const OWNER_OR_ADMIN = new Set([
  "src/app/[locale]/me/charger-operator/[id]/accounting/actions.ts",
  "src/app/[locale]/me/listing/[companyId]/assets/[assetId]/actions.ts",
  "src/app/[locale]/me/listing/[companyId]/assets/actions.ts",
  "src/app/[locale]/me/listing/actions.ts",
  "src/app/[locale]/me/settings/interface/actions.ts",
  "src/app/api/v1/accounts/[id]/statement/route.ts",
  "src/app/api/v1/accounts/route.ts",
  "src/app/api/v1/assets/[id]/alerts/[alertId]/route.ts",
  "src/app/api/v1/assets/[id]/keys/[keyId]/route.ts",
  "src/app/api/v1/assets/[id]/keys/route.ts",
  "src/app/api/v1/assets/[id]/sale-rules/route.ts",
  "src/app/api/v1/assets/[id]/tokens/route.ts",
  "src/app/api/v1/assets/route.ts",
  "src/app/api/v1/charger-operators/[id]/accounting/export/route.ts",
  "src/app/api/v1/charger-operators/[id]/accounting/route.ts",
  "src/app/api/v1/companies/[id]/listing-application/route.ts",
  "src/app/api/v1/coop/[id]/votes/route.ts",
  "src/app/api/v1/listing-applications/route.ts",
  "src/app/api/v1/marketing/media/[assetId]/route.ts",
  "src/app/api/v1/partners/[id]/pricing/history/route.ts",
  "src/app/api/v1/pipeline/documents/[documentId]/route.ts",
  "src/app/api/v1/receipts/[id]/route.ts",
  "src/app/api/v1/ticket-photos/[key]/route.ts",
]);

/** Скрипты, которые действуют правом ADMIN: каждый подписывается `scriptActor`. */
const ADMIN_SCRIPTS = [
  "scripts/grant-admin.ts",
  "scripts/block-account.ts",
  "scripts/lock-e2e-fixture-logins.ts",
  "scripts/seed-card-templates.ts",
];

/**
 * Скрипты, которые пишут в базу, но не действием администратора.
 */
const SCRIPT_EXEMPT = new Map<string, string>([
  // Начальное наполнение справочников при развёртывании: производители, зоны,
  // планы по умолчанию. Это установка, а не решение человека с правами.
  ["scripts/seed.ts", "наполнение справочников при развёртывании"],
  // Нагрузочный замер матчинга §17 — запускается только на одноразовой базе
  // (`poolwatt_test`), строит и убирает свою книгу заявок.
  ["scripts/load-matching.ts", "нагрузочный замер на одноразовой базе"],
  // Один тестовый пункт для оракула PLWT, идемпотентно по имени; учёток и
  // прав не трогает.
  ["scripts/seed-plwt-test-point.ts", "тестовый пункт имитатора PLWT"],
]);

const SCRIPT_WRITES = /\.(update|updateMany|create|createMany|upsert|delete|deleteMany)\(/;

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...walk(full));
      continue;
    }
    if (!/\.(ts|tsx)$/.test(entry)) continue;
    if (/\.test\.(ts|tsx)$/.test(entry)) continue;
    out.push(full);
  }
  return out;
}

function rel(file: string): string {
  return relative(ROOT, file).split("\\").join("/");
}

function isRoute(file: string): boolean {
  return /(^|\/)route\.ts$/.test(rel(file));
}

function isServerActions(source: string): boolean {
  return USE_SERVER.test(source);
}

/** Админские файлы сайта: страницы админки, `/v1/admin` и всё, что зовёт `operatorUser(`. */
function adminFiles(): string[] {
  const set = new Set<string>();
  for (const file of walk(ADMIN_PAGES)) {
    if (/\.ts$/.test(file) && isServerActions(readFileSync(file, "utf8"))) set.add(rel(file));
  }
  for (const file of walk(ADMIN_API)) {
    if (isRoute(file)) set.add(rel(file));
  }
  for (const file of walk(APP)) {
    if (!/\.ts$/.test(file)) continue;
    const source = readFileSync(file, "utf8");
    if (!isRoute(file) && !isServerActions(source)) continue;
    if (OPERATOR_CALL.test(source)) set.add(rel(file));
  }
  return [...set].sort();
}

type Chunk = { name: string; body: string };

/** Экспортируемые функции файла: от `export … NAME` до следующего `export `. */
function exportedChunks(source: string): Chunk[] {
  const head = /^export\s+(?:async\s+function\s+|function\s+|const\s+|let\s+)(\w+)/gm;
  const starts: Array<{ name: string; index: number }> = [];
  for (const m of source.matchAll(head)) starts.push({ name: m[1], index: m.index ?? 0 });
  return starts.map((s, i) => {
    const rest = source.slice(s.index + 1);
    const next = rest.search(/^export\s/m);
    const end = next === -1 ? source.length : s.index + 1 + next;
    return { name: s.name, body: source.slice(s.index, end) };
  });
}

function offendersIn(file: string): string[] {
  const source = readFileSync(join(ROOT, file), "utf8");
  const serverActions = isServerActions(source);
  return exportedChunks(source)
    .filter((c) => serverActions || (isRoute(file) && MUTATING_HANDLER.has(c.name)))
    .filter((c) => !RECORDS.test(c.body))
    .map((c) => `${file}#${c.name}`);
}

describe("журнал администраторов: каждое действие с правом ADMIN пишет строку", () => {
  it("каждое серверное действие и изменяющий маршрут админки зовёт recordAdminAction", () => {
    const offenders = adminFiles().flatMap(offendersIn);
    expect(offenders).toEqual([]);
  });

  it("список админских файлов", () => {
    const list = adminFiles();
    // Пустой список значил бы, что сторож ослеп (сменились пути), а не что
    // всё хорошо.
    expect(list.length).toBeGreaterThan(20);
    for (const known of [
      "src/app/[locale]/admin/build-requests/actions.ts",
      "src/app/[locale]/admin/contractors/actions.ts",
      "src/app/[locale]/admin/fee-plans/actions.ts",
      "src/app/[locale]/admin/listings/actions.ts",
      "src/app/[locale]/admin/marketing/actions.ts",
      "src/app/[locale]/admin/points/actions.ts",
      "src/app/[locale]/admin/receipt-claims/actions.ts",
      "src/app/[locale]/admin/reconciliation/actions.ts",
      "src/app/[locale]/admin/roaming/actions.ts",
      "src/app/[locale]/admin/zones/actions.ts",
      "src/app/api/v1/admin/fee-plans/route.ts",
      "src/app/api/v1/admin/fee-plans/[id]/route.ts",
      "src/app/api/v1/admin/reconciliation/route.ts",
      "src/app/api/v1/admin/partner-plans/route.ts",
      "src/app/api/v1/admin/roaming/corridors/route.ts",
      "src/app/api/v1/admin/roaming/agreements/[id]/netting/route.ts",
      "src/app/api/v1/admin/receipt-claims/[id]/route.ts",
      "src/app/api/v1/admin/receipt-claims/[id]/correction/route.ts",
      "src/app/api/v1/admin/content/[id]/route.ts",
      "src/app/api/v1/admin/build-requests/[id]/route.ts",
      "src/app/api/v1/admin/contractors/[id]/route.ts",
      "src/app/api/v1/admin/points/[id]/route.ts",
      "src/app/api/v1/admin/companies/[id]/screening/route.ts",
      "src/app/api/v1/admin/zones/[id]/refresh/route.ts",
      ...KNOWN_OPERATOR_ELSEWHERE,
    ]) {
      expect(list).toContain(known);
    }
  });

  it("операторский вызов вне /admin и /v1/admin — только в известных файлах", () => {
    const elsewhere = adminFiles().filter(
      (f) => !f.startsWith("src/app/[locale]/admin/") && !f.startsWith("src/app/api/v1/admin/"),
    );
    // Новый файл с `operatorUser(` сам попадает под первую проверку; здесь —
    // чтобы его появление было замечено и внесено в список осознанно.
    expect(elsewhere).toEqual([...KNOWN_OPERATOR_ELSEWHERE].sort());
  });

  it("сравнение роли с ADMIN вне админки — только в известных файлах «владелец или оператор»", () => {
    const admin = new Set(adminFiles());
    const unknown = walk(APP)
      .filter((file) => /\.ts$/.test(file))
      .filter((file) => {
        const source = readFileSync(file, "utf8");
        return (isRoute(file) || isServerActions(source)) && ROLE_ADMIN.test(source);
      })
      .map(rel)
      .filter((file) => !admin.has(file) && !OWNER_OR_ADMIN.has(file));
    expect(unknown).toEqual([]);
  });

  it("сторож разбирает файл на экспортируемые функции", () => {
    const chunks = exportedChunks(
      [
        '"use server";',
        "export type R = { ok: boolean };",
        "export async function a() { recordAdminAction({}); }",
        "function helper() {}",
        "export async function b() { return 1; }",
      ].join("\n"),
    );
    expect(chunks.map((c) => c.name)).toEqual(["a", "b"]);
    expect(chunks[0].body).toContain("recordAdminAction(");
    expect(chunks[1].body).not.toContain("recordAdminAction(");
  });
});

describe("журнал администраторов: скрипты", () => {
  it("админские скрипты пишут журнал и подписываются scriptActor", () => {
    const offenders = ADMIN_SCRIPTS.filter((file) => {
      const source = readFileSync(join(ROOT, file), "utf8");
      return !source.includes("recordAdminAction(") || !source.includes("scriptActor(");
    });
    expect(offenders).toEqual([]);
  });

  it("каждый скрипт, который пишет в базу, — админский или в списке исключений", () => {
    const admin = new Set(ADMIN_SCRIPTS);
    const unlisted = walk(SCRIPTS)
      .filter((file) => {
        const source = readFileSync(file, "utf8");
        return /\bprisma\./.test(source) && SCRIPT_WRITES.test(source);
      })
      .map(rel)
      .filter((file) => !admin.has(file) && !SCRIPT_EXEMPT.has(file));
    expect(unlisted).toEqual([]);
  });

  it("исключения не устарели: каждый файл из списка существует", () => {
    for (const file of SCRIPT_EXEMPT.keys()) expect(existsSync(join(ROOT, file))).toBe(true);
  });
});

/**
 * Открытый долг «атомарность» (ревью 7b, Б3; dex-53 16:58, п. 6): здесь действие
 * делает сервис без транзакции наружу, и строка журнала пишется после него без
 * исключения. Список закрыт: новое место пишет журнал в транзакции действия
 * (`recordAdminAction(entry, tx)`), а файл уходит из списка, когда его сервис
 * получит параметр tx.
 */
const ATOMICITY_DEBT = new Set([
  "src/app/[locale]/admin/build-requests/actions.ts",
  "src/app/[locale]/admin/contractors/actions.ts",
  "src/app/[locale]/admin/fee-plans/actions.ts",
  "src/app/[locale]/admin/listings/actions.ts",
  "src/app/[locale]/admin/marketing/actions.ts",
  "src/app/[locale]/admin/points/actions.ts",
  "src/app/[locale]/admin/receipt-claims/actions.ts",
  "src/app/[locale]/admin/reconciliation/actions.ts",
  "src/app/[locale]/admin/roaming/actions.ts",
  "src/app/[locale]/admin/zones/actions.ts",
  "src/app/api/v1/admin/build-requests/[id]/route.ts",
  "src/app/api/v1/admin/companies/[id]/screening/route.ts",
  "src/app/api/v1/admin/content/[id]/route.ts",
  "src/app/api/v1/admin/contractors/[id]/route.ts",
  "src/app/api/v1/admin/fee-plans/[id]/route.ts",
  "src/app/api/v1/admin/fee-plans/route.ts",
  "src/app/api/v1/admin/partner-plans/route.ts",
  "src/app/api/v1/admin/points/[id]/route.ts",
  "src/app/api/v1/admin/receipt-claims/[id]/correction/route.ts",
  "src/app/api/v1/admin/receipt-claims/[id]/route.ts",
  "src/app/api/v1/admin/reconciliation/route.ts",
  "src/app/api/v1/admin/roaming/agreements/[id]/netting/route.ts",
  "src/app/api/v1/admin/roaming/corridors/route.ts",
  "src/app/api/v1/admin/zones/[id]/refresh/route.ts",
  "src/app/api/v1/listing-applications/[id]/decision/route.ts",
]);

describe("журнал администраторов: запись без транзакции — только в долге", () => {
  it("recordAdminActionOrLog зовут только 25 файлов долга", () => {
    // Весь src и scripts, а не только админка: новое место может появиться где угодно.
    const users = [...walk(join(ROOT, "src")), ...walk(join(ROOT, "scripts"))]
      .filter((file) => /\.(ts|tsx)$/.test(file) && !/\.test\.(ts|tsx)$/.test(file))
      .map(rel)
      .filter((file) => file !== "src/lib/audit/admin-log.ts")
      .filter((file) => /\brecordAdminActionOrLog\(/.test(readFileSync(join(ROOT, file), "utf8")));
    expect(users.filter((file) => !ATOMICITY_DEBT.has(file))).toEqual([]);
  });

  it("в долге ровно 25 файлов, и каждый из них ещё в долгу", () => {
    expect(ATOMICITY_DEBT.size).toBe(25);
    for (const file of ATOMICITY_DEBT) {
      expect(readFileSync(join(ROOT, file), "utf8"), file).toMatch(/\brecordAdminActionOrLog\(/);
    }
  });
});
