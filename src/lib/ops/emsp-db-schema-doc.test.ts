// Сторож документа «Схема базы данных шлюза»
// (`docs/integration/emsp-db-schema.md`, результат 4 этапа 1 единого ТЗ).
//
// Документ схемы расходится с базой быстрее любого другого: поле добавляют
// миграцией, документ правят «потом». А по документу схемы чужая сторона и
// новый разработчик понимают, где что лежит, — и начинают писать запросы к
// полям, которых нет.
//
// Поэтому перечень таблиц сверяется с `prisma/schema.prisma` в обе стороны, а
// каждое уникальное ограничение — то, на чём держится идемпотентность денег, —
// обязано быть названо в документе и существовать в схеме.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const DOC = join(ROOT, "docs/integration/emsp-db-schema.md");
const doc = existsSync(DOC) ? readFileSync(DOC, "utf8") : "";
const schema = readFileSync(join(ROOT, "prisma/schema.prisma"), "utf8");

const SECTIONS = [
  "## Рамки и как читать",
  "## Таблицы шлюза",
  "## Каталог: стороны, площадки, точки, разъёмы, тарифы",
  "## Сеанс, итоговая запись и спор",
  "## Холд",
  "## Сверка",
  "## Журнал сообщений хаба и наценка",
  "## На чём держится идемпотентность",
  "## Что не относится к шлюзу",
  "## Чего ещё нет",
];

/** Таблицы роуминга между своими сетями — §8 старого ТЗ, не этот шлюз. */
const NOT_GATEWAY = ["RoamingAgreement", "RoamingSettlement"];

type Model = { name: string; body: string };

function models(): Model[] {
  return [...schema.matchAll(/^model (\w+) \{([\s\S]*?)^\}/gm)].map((m) => ({
    name: m[1],
    body: m[2],
  }));
}

function gatewayModels(): Model[] {
  return models().filter(
    (m) =>
      (m.name.startsWith("Roaming") || m.name === "HubMessage" || m.name === "MarkupRule") &&
      !NOT_GATEWAY.includes(m.name),
  );
}

function sectionBody(heading: string): string {
  const start = doc.indexOf(heading);
  if (start < 0) return "";
  const rest = doc.slice(start + heading.length);
  const next = rest.search(/^## /m);
  return next < 0 ? rest : rest.slice(0, next);
}

/** Имена таблиц, названные в документе обратными кавычками. */
function tablesInDoc(): Set<string> {
  return new Set(
    [...doc.matchAll(/`(Roaming\w+|HubMessage|MarkupRule)`/g)].map((m) => m[1]),
  );
}

/** Уникальные ограничения модели в форме «поле» или «поле + поле». */
function uniquesOf(model: Model): string[] {
  const out: string[] = [];
  for (const m of model.body.matchAll(/@@unique\(\[([^\]]+)\]\)/g)) {
    out.push(
      m[1]
        .split(",")
        .map((s) => s.trim())
        .join(" + "),
    );
  }
  for (const line of model.body.split("\n")) {
    if (line.includes("@unique") && !line.trim().startsWith("@@")) {
      out.push(line.trim().split(/\s+/)[0]);
    }
  }
  return out;
}

describe("документ схемы шлюза", () => {
  it("существует", () => {
    expect(existsSync(DOC)).toBe(true);
  });

  it("содержит все десять разделов", () => {
    for (const heading of SECTIONS) expect(doc, heading).toContain(heading);
  });

  it("не называет разделов сверх этих десяти", () => {
    expect([...doc.matchAll(/^## .+$/gm)].map((m) => m[0])).toEqual(SECTIONS);
  });
});

describe("перечень таблиц сверяется со схемой в обе стороны", () => {
  it("каждая таблица шлюза названа в документе", () => {
    const named = tablesInDoc();
    for (const model of gatewayModels()) {
      expect(named, `таблица ${model.name} не названа в документе`).toContain(model.name);
    }
    expect(gatewayModels().length).toBeGreaterThan(10);
  });

  it("каждая названная таблица есть в схеме", () => {
    const real = new Set(models().map((m) => m.name));
    for (const name of tablesInDoc()) {
      expect(real, `таблицы ${name} нет в схеме`).toContain(name);
    }
  });

  it("счёт таблиц в документе совпадает со схемой", () => {
    const body = sectionBody("## Таблицы шлюза");
    const match = body.match(/(\d+)\s+таблиц/);
    expect(match, "счёт таблиц не назван").not.toBeNull();
    expect(Number(match![1])).toBe(gatewayModels().length);
  });

  it("таблицы роуминга между своими сетями названы не нашими и с причиной", () => {
    const body = sectionBody("## Что не относится к шлюзу");
    for (const name of NOT_GATEWAY) {
      expect(body, `${name} не отделён от шлюза`).toContain(name);
    }
    expect(body).toMatch(/§8/);
    // Названия мало: раздел должен отрицать принадлежность, а не упоминать её.
    expect(body, "раздел не отрицает принадлежность к шлюзу").toMatch(
      /не таблицы этого шлюза/,
    );
  });

  it("§8-таблицы не стоят в перечне таблиц шлюза", () => {
    const body = sectionBody("## Таблицы шлюза");
    for (const name of NOT_GATEWAY) {
      expect(body, `${name} попал в перечень таблиц шлюза`).not.toContain(name);
    }
  });
});

describe("уникальные ограничения", () => {
  it("каждое ограничение схемы названо в документе", () => {
    for (const model of gatewayModels()) {
      for (const unique of uniquesOf(model)) {
        expect(doc, `${model.name}: ограничение «${unique}» не названо`).toContain(unique);
      }
    }
  });

  it("раздел про идемпотентность называет три денежных ограничения", () => {
    const body = sectionBody("## На чём держится идемпотентность");
    for (const unique of ["hubId + sessionId", "hubId + cdrId", "idempotencyKey"]) {
      expect(body, `не названо ограничение ${unique}`).toContain(unique);
    }
  });

  it("у холда уникальны и сеанс, и ключ нажатия", () => {
    const hold = gatewayModels().find((m) => m.name === "RoamingHold");
    expect(hold, "модели RoamingHold нет").toBeDefined();
    const uniques = uniquesOf(hold!);
    expect(uniques).toContain("sessionRowId");
    expect(uniques).toContain("idempotencyKey");
  });

  it("списание без номера итоговой записи запрещено кодом, и документ это называет", () => {
    const body = sectionBody("## Холд");
    expect(body).toContain("CaptureWithoutCdrError");
    expect(readFileSync(join(ROOT, "src/lib/emsp/hold-store.ts"), "utf8")).toContain(
      "class CaptureWithoutCdrError",
    );
  });
});

describe("миграции", () => {
  it("каждая названная миграция существует", () => {
    const named = [
      ...doc.matchAll(/`(prisma\/migrations\/[A-Za-z0-9_]+)`/g),
    ].map((m) => m[1]);
    expect(named.length).toBeGreaterThan(0);
    for (const path of named) {
      expect(existsSync(join(ROOT, path)), `нет миграции ${path}`).toBe(true);
    }
  });
});

describe("чего ещё нет", () => {
  it("у каждой строки названа причина", () => {
    const body = sectionBody("## Чего ещё нет");
    const items = [...body.matchAll(/^- \*\*(.+?)\*\*(.*)$/gm)];
    expect(items.length).toBeGreaterThanOrEqual(3);
    for (const item of items) {
      expect(item[2], `строка «${item[1]}» без причины`).toMatch(/—|: /);
      expect(item[2].length, `строка «${item[1]}» без причины`).toBeGreaterThan(20);
    }
  });
});
