// Сторож против расхождения документа архитектуры шлюза с деревом — этап 1
// единого ТЗ, результат 1.
//
// Документ описывает построенное. Разойдись он с кодом — ему всё равно
// поверят: по нему будут читать шлюз Hubject на сертификации, команда
// Trientes и тот, кто сядет за шлюз после нас. Поэтому сверка идёт в обе
// стороны.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const DOC_PATH = join(ROOT, "docs/integration/emsp-gateway-architecture.md");

const doc = readFileSync(DOC_PATH, "utf8");

/** Всё, что документ заключил в обратные кавычки. */
function ticked(text: string): string[] {
  return [...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]);
}

const SECTIONS = [
  "Рамки и место шлюза",
  "Стек: почему сами, а не на библиотеке",
  "Сервисы",
  "Данные",
  "Очереди и расписание",
  "Хранилище секретов",
  "Развёртывание",
  "Мониторинг",
  "Чего ещё нет",
] as const;

describe("документ архитектуры шлюза eMSP", () => {
  it("состоит из девяти разделов ТЗ", () => {
    const headings = [...doc.matchAll(/^## (.+)$/gm)].map((m) => m[1].trim());
    expect(headings).toEqual([...SECTIONS]);
  });

  it("называет ровно те процессы pm2, что заведены в ecosystem.config.js", () => {
    const config = readFileSync(join(ROOT, "ecosystem.config.js"), "utf8");
    const configured = new Set(
      [...config.matchAll(/name:\s*"([^"]+)"/g)].map((m) => m[1]),
    );
    const named = new Set(ticked(doc).filter((t) => t.startsWith("poolwatt-")));

    expect([...named].sort()).toEqual([...configured].sort());
  });

  it("не ссылается ни на один путь, которого нет на диске", () => {
    const paths = ticked(doc).filter((t) =>
      /^[a-z0-9_.-]+\/[A-Za-z0-9_.[\]/-]*$/.test(t),
    );
    expect(paths.length).toBeGreaterThan(10);

    const missing = paths.filter((p) => !existsSync(join(ROOT, p)));
    expect(missing).toEqual([]);
  });

  it("называет все таблицы шлюза, какие есть в схеме", () => {
    const schema = readFileSync(join(ROOT, "prisma/schema.prisma"), "utf8");
    // `RoamingAgreement` и `RoamingSettlement` исключены нарочно: это
    // взаимозачёт зон §16, а не шлюз этапа 1.
    const models = [...schema.matchAll(/^model (Roaming\w+|HubMessage|MarkupRule)\s/gm)]
      .map((m) => m[1])
      .filter((m) => m !== "RoamingAgreement" && m !== "RoamingSettlement");

    const missing = models.filter((m) => !doc.includes(m));
    expect(missing).toEqual([]);
  });
});
