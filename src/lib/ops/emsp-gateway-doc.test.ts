// Сторож против расхождения документа архитектуры шлюза с деревом — этап 1
// единого ТЗ, результат 1.
//
// Документ описывает построенное. Разойдись он с кодом — ему всё равно
// поверят: по нему будут читать шлюз Hubject на сертификации, команда
// Trientes и тот, кто сядет за шлюз после нас. Поэтому сверка идёт в обе
// стороны.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { OICP_MODULES } from "@/lib/emsp/oicp/endpoints";

const ROOT = process.cwd();
const DOC_PATH = join(ROOT, "docs/integration/emsp-gateway-architecture.md");

const doc = readFileSync(DOC_PATH, "utf8");

/** Всё, что документ заключил в обратные кавычки. */
function ticked(text: string): string[] {
  return [...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]);
}

/** Строки таблицы секретов: переменная и файл, который её читает. */
function secretRows(): { name: string; reader: string | null }[] {
  const section = doc.split("\n## Хранилище секретов\n")[1]?.split("\n## ")[0] ?? "";
  const out: { name: string; reader: string | null }[] = [];
  for (const line of section.split("\n")) {
    const cells = line.split("|").map((c) => c.trim());
    if (cells.length < 5) continue;
    const name = cells[1].replace(/`/g, "");
    if (!/^[A-Z][A-Z0-9_]{2,}$/.test(name)) continue;
    const reader = cells[3].replace(/`/g, "").trim();
    out.push({ name, reader: reader === "—" ? null : reader });
  }
  return out;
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

  it("в таблице секретов у каждой переменной назван читатель, и он её читает", () => {
    const rows = secretRows();
    expect(rows.length).toBeGreaterThan(3);

    for (const row of rows) {
      if (!row.reader) continue;
      expect(existsSync(join(ROOT, row.reader)), `${row.reader} не существует`).toBe(true);
      const source = readFileSync(join(ROOT, row.reader), "utf8");
      expect(source.includes(row.name), `${row.reader} не читает ${row.name}`).toBe(true);
    }
  });

  it("перечисляет ровно те модули OICP, что есть у адаптера", () => {
    const named = new Set(
      ticked(doc).filter((t) => (OICP_MODULES as readonly string[]).includes(t)),
    );
    expect([...named].sort()).toEqual([...OICP_MODULES].sort());
  });

  it("у каждой строки «чего ещё нет» названа причина", () => {
    const section = doc.split("\n## Чего ещё нет\n")[1]?.split("\n## ")[0] ?? "";
    // Строка списка переносится по ширине, поэтому продолжения склеиваются:
    // причина меряется целиком, а не по первой строке.
    const items: string[] = [];
    for (const line of section.split("\n")) {
      if (line.startsWith("- **")) items.push(line);
      else if (line.startsWith("  ") && items.length > 0) items[items.length - 1] += ` ${line.trim()}`;
    }
    expect(items.length).toBeGreaterThanOrEqual(5);

    for (const item of items) {
      const reason = item.split("** — ")[1] ?? "";
      expect(reason.length, `без причины: ${item.slice(0, 80)}`).toBeGreaterThan(80);
    }
  });

  it("граница ядра и адаптера: ядро знает про протокол ровно один раз", () => {
    // Документ обещает, что единственный импорт адаптера в ядре — словарь
    // стандартов разъёмов. Появится второй — обещание станет неправдой, и
    // переписать придётся раздел, а не тест.
    const dir = join(ROOT, "src/lib/emsp");
    const offenders: string[] = [];
    for (const entry of readdirSync(dir)) {
      if (!entry.endsWith(".ts") || entry.endsWith(".test.ts")) continue;
      const source = readFileSync(join(dir, entry), "utf8");
      for (const match of source.matchAll(/from "\.\/oicp\/([a-z-]+)"/g)) {
        offenders.push(`${entry} → oicp/${match[1]}`);
      }
    }
    expect(offenders).toEqual(["driver-filters.ts → oicp/plugs"]);
    expect(doc).toContain("src/lib/emsp/driver-filters.ts");
  });

  it("транспорт к хабу не предъявляет аутентификации — пока так, так и написано", () => {
    const client = readFileSync(join(ROOT, "src/lib/emsp/oicp/client.ts"), "utf8");
    // Появится mTLS или заголовок с токеном — этот случай упадёт, и раздел
    // «Чего ещё нет» придётся переписать. Так и задумано.
    expect(client).not.toMatch(/HUB_OICP_TOKEN|authorization|\bcert\b|pfx/i);
    expect(doc).toContain("аутентификации к хабу");
  });
});
