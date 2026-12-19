// Сторож против расхождения документа OpenAPI с кодом — этап 1 единого ТЗ,
// результат 2.
//
// Документ, который разошёлся с кодом, вреднее его отсутствия: ему верят.
// Поэтому сверка идёт в обе стороны — маршрут без описания и описание со
// статусом `built` без маршрута одинаково валят тест.

import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const DOC_PATH = join(ROOT, "docs/integration/charging-openapi.json");
const ROUTES_DIR = join(ROOT, "src/app/api/v1/charging");

type Operation = Record<string, unknown>;
type Doc = {
  openapi: string;
  info: Record<string, unknown>;
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, unknown>; responses: Record<string, unknown> };
  "x-poolwatt-error-codes": Record<string, string>;
};

const doc = JSON.parse(readFileSync(DOC_PATH, "utf8")) as Doc;

const METHODS = ["get", "post", "put", "patch", "delete"] as const;

function operations(): { path: string; method: string; op: Operation }[] {
  const out: { path: string; method: string; op: Operation }[] = [];
  for (const [path, item] of Object.entries(doc.paths)) {
    for (const method of METHODS) {
      const op = item[method];
      if (op) out.push({ path, method, op });
    }
  }
  return out;
}

/** `/v1/charging/sessions/{id}` → `src/app/api/v1/charging/sessions/[id]/route.ts` */
function routeFileFor(path: string): string {
  const rest = path.replace(/^\/v1\/charging/, "").replace(/\{([^}]+)\}/g, "[$1]");
  return join(ROUTES_DIR, rest, "route.ts");
}

/** Все маршруты каталога — то, что действительно отвечает. */
function routeFiles(dir = ROUTES_DIR, prefix = "/v1/charging"): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...routeFiles(full, `${prefix}/${entry}`));
    } else if (entry === "route.ts") {
      out.push(prefix);
    }
  }
  return out;
}

const asPathTemplate = (route: string): string => route.replace(/\[([^\]]+)\]/g, "{$1}");

describe("документ OpenAPI приложения", () => {
  it("разбирается и объявляет версию 3.1", () => {
    expect(doc.openapi).toBe("3.1.0");
    expect(Object.keys(doc.paths).length).toBeGreaterThan(0);
  });

  it("у каждого метода проставлено, построен он или нет", () => {
    const missing = operations()
      .filter(({ op }) => !["built", "planned"].includes(String(op["x-poolwatt-status"])))
      .map(({ path, method }) => `${method.toUpperCase()} ${path}`);
    expect(missing).toEqual([]);
  });

  it("у каждого незастроенного метода названо, чем он держится", () => {
    const silent = operations()
      .filter(({ op }) => op["x-poolwatt-status"] === "planned" && !op["x-poolwatt-blocked-by"])
      .map(({ path, method }) => `${method.toUpperCase()} ${path}`);
    expect(silent).toEqual([]);
  });

  it("каждый построенный метод существует маршрутом", () => {
    const phantom = operations()
      .filter(({ op }) => op["x-poolwatt-status"] === "built")
      .filter(({ path }) => !existsSync(routeFileFor(path)))
      .map(({ path, method }) => `${method.toUpperCase()} ${path}`);
    expect(phantom).toEqual([]);
  });

  it("каждый живой маршрут описан в документе", () => {
    const undocumented = routeFiles()
      .map(asPathTemplate)
      .filter((path) => !doc.paths[path]);
    expect(undocumented).toEqual([]);
  });

  it("у каждого построенного чтения есть пример ответа", () => {
    const bare = operations()
      .filter(({ op, path }) => op["x-poolwatt-status"] === "built" && path !== "/v1/charging/openapi")
      .filter(({ op }) => {
        const responses = op.responses as Record<string, { content?: Record<string, { example?: unknown }> }>;
        const content = responses?.["200"]?.content ?? {};
        return !Object.values(content).some((media) => media.example !== undefined);
      })
      .map(({ path, method }) => `${method.toUpperCase()} ${path}`);
    expect(bare).toEqual([]);
  });

  it("коды ошибок ТЗ перечислены и в схеме, и в таблице", () => {
    const table = Object.keys(doc["x-poolwatt-error-codes"]);
    const schema = doc.components.schemas.Error as {
      properties: { code: { enum: string[] } };
    };
    expect([...schema.properties.code.enum].sort()).toEqual([...table].sort());
    for (const required of [
      "EVSE_UNAVAILABLE",
      "TARIFF_UNKNOWN",
      "QUOTE_EXPIRED",
      "INSUFFICIENT_FUNDS",
      "START_REJECTED",
      "START_TIMEOUT",
      "HUB_UNAVAILABLE",
    ]) {
      expect(table).toContain(required);
    }
  });

  it("все ссылки на схемы ведут в существующие", () => {
    const text = JSON.stringify(doc);
    const refs = [...text.matchAll(/"#\/components\/(schemas|responses)\/([A-Za-z0-9_]+)"/g)];
    const broken = refs
      .filter(([, kind, name]) => {
        const bag = kind === "schemas" ? doc.components.schemas : doc.components.responses;
        return !(name in bag);
      })
      .map(([, kind, name]) => `${kind}/${name}`);
    expect([...new Set(broken)]).toEqual([]);
  });
});
