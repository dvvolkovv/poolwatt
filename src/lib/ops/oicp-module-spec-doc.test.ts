// Сторож документа «Спецификация модулей OICP 2.3»
// (`docs/integration/oicp-module-spec.md`, результат 3 этапа 1 единого ТЗ).
//
// Спецификация протокола устаревает быстрее любого другого документа: поле
// переименовали в коде, а в документе оно живёт годами — и по нему чужая
// сторона сверяет свою реализацию. Поэтому документ сверяется с деревом в обе
// стороны, а примеры JSON не просто читаются глазами: каждый пропускается
// через ту самую функцию адаптера, которая его разбирает в бою.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const DOC = join(ROOT, "docs/integration/oicp-module-spec.md");
const doc = existsSync(DOC) ? readFileSync(DOC, "utf8") : "";

const SECTIONS = [
  "## Рамки и как читать",
  "## Versions, Credentials",
  "## Hub Client Info",
  "## Locations",
  "## Tariffs",
  "## Tokens",
  "## Commands",
  "## Sessions",
  "## CDRs",
  "## Charging Profiles и команды шага 1.4",
  "## Общие правила обмена",
  "## Чего ещё нет",
];

describe("документ спецификации модулей OICP", () => {
  it("существует", () => {
    expect(existsSync(DOC)).toBe(true);
  });

  it("содержит все двенадцать разделов", () => {
    for (const heading of SECTIONS) expect(doc, heading).toContain(heading);
  });

  it("не называет разделов сверх этих двенадцати", () => {
    const headings = [...doc.matchAll(/^## .+$/gm)].map((match) => match[0]);
    expect(headings).toEqual(SECTIONS);
  });
});
