// Сторож документа «Бэклог этапа 1»
// (`docs/integration/roaming-backlog.md`, результат 10 единого ТЗ).
//
// Бэклог врёт арифметикой. Строки правят по одной, итоги пишут руками, и через
// месяц сумма оценок в сводке не имеет отношения к сумме оценок в таблицах —
// а именно сводку читает владелец, когда спрашивает срок. Поэтому все числа
// сводки здесь пересчитываются из строк задач, а не сверяются со словами.
//
// Второе: «сделано» обязано назвать существующий файл, «ждёт владельца» —
// настоящий гейт или решение владельца. Бэклог, в котором сделанным объявлено
// несуществующее, хуже отсутствия бэклога.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const DOC = join(ROOT, "docs/integration/roaming-backlog.md");
const doc = existsSync(DOC) ? readFileSync(DOC, "utf8") : "";

const SECTIONS = [
  "## Рамки и как читать",
  "## Десять результатов этапа 1",
  "## Шаг 1.0 — ID провайдера, договор, архитектура",
  "## Шаг 1.1 — шлюз MVP, тарифный движок, платёжный контур",
  "## Шаг 1.2 — сертификация, экраны, админка наценок и сверки",
  "## Шаг 1.3 — пилот",
  "## Сводка по шагам",
  "## Как считались оценки",
  "## Порядок работ и чем что заблокировано",
  "## Чего ещё нет",
];

const STEPS = ["1.0", "1.1", "1.2", "1.3"] as const;
const STATES = ["сделано", "наше", "ждёт владельца"] as const;

/** Окна ТЗ по шагам, в месяцах. Верхняя граница — «1–2 мес» это 2. */
const WINDOW_MONTHS: Record<string, number> = { "1.0": 1, "1.1": 2, "1.2": 2, "1.3": 1 };

function sectionBody(heading: string): string {
  const start = doc.indexOf(heading);
  if (start < 0) return "";
  const rest = doc.slice(start + heading.length);
  const next = rest.search(/^## /m);
  return next < 0 ? rest : rest.slice(0, next);
}

type Task = { id: string; step: string; title: string; days: number; state: string; note: string };

function tasks(): Task[] {
  const out: Task[] = [];
  for (const m of doc.matchAll(
    /^\|\s*(1\.[0-3]\.\d+)\s*\|([^|]+)\|\s*([\d,]+)\s*\|\s*([^|]+?)\s*\|([^|]+)\|\s*$/gm,
  )) {
    out.push({
      id: m[1],
      step: m[1].slice(0, 3),
      title: m[2].trim(),
      days: Number(m[3].replace(",", ".")),
      state: m[4].trim(),
      note: m[5].trim(),
    });
  }
  return out;
}

function pathsOf(cell: string): string[] {
  // `scripts/` в этом перечне с 20.12: задача бэклога бывает закрыта скриптом
  // (нагрузочные пробы, подставной узел), и без этой приставки такая строка не
  // могла назвать свой файл вовсе.
  return [...cell.matchAll(/`((?:src|docs|prisma|tests|worker|bot|scripts)\/[^`]+)`/g)].map(
    (m) => m[1],
  );
}

const gatesSrc = existsSync(join(ROOT, "src/lib/exchange/gates.ts"))
  ? readFileSync(join(ROOT, "src/lib/exchange/gates.ts"), "utf8")
  : "";

describe("документ бэклога", () => {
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

describe("строки задач", () => {
  it("в каждом шаге есть задачи, номера идут подряд с единицы", () => {
    const all = tasks();
    expect(all.length).toBeGreaterThan(20);
    for (const step of STEPS) {
      const ids = all.filter((t) => t.step === step).map((t) => Number(t.id.split(".")[2]));
      expect(ids.length, `у шага ${step} нет задач`).toBeGreaterThan(0);
      expect(ids, `номера шага ${step} идут не подряд`).toEqual(
        ids.map((_, i) => i + 1),
      );
    }
  });

  it("у каждой задачи известное состояние и оценка больше нуля", () => {
    for (const task of tasks()) {
      expect(STATES, `${task.id}: состояние «${task.state}»`).toContain(task.state);
      expect(task.days, `${task.id}: оценка ${task.days}`).toBeGreaterThan(0);
    }
  });

  it("«сделано» называет существующий файл", () => {
    const done = tasks().filter((t) => t.state === "сделано");
    expect(done.length).toBeGreaterThan(5);
    for (const task of done) {
      const paths = pathsOf(task.note);
      expect(paths.length, `${task.id}: сделано, а файл не назван`).toBeGreaterThan(0);
      for (const path of paths) {
        expect(existsSync(join(ROOT, path)), `${task.id}: нет файла ${path}`).toBe(true);
      }
    }
  });

  it("«ждёт владельца» называет настоящий гейт или решение владельца", () => {
    const waiting = tasks().filter((t) => t.state === "ждёт владельца");
    expect(waiting.length).toBeGreaterThan(3);
    for (const task of waiting) {
      const gates = [...task.note.matchAll(/`(\w+Open)`/g)].map((m) => m[1]);
      const hasGate = gates.length > 0;
      for (const gate of gates) {
        expect(gatesSrc, `${task.id}: гейта ${gate} нет в коде`).toContain(
          `export function ${gate}`,
        );
      }
      if (!hasGate) {
        expect(task.note, `${task.id}: ни гейта, ни решения владельца`).toMatch(
          /решение владельца/,
        );
      }
      expect(task.note.length, `${task.id}: основание слишком коротко`).toBeGreaterThan(20);
    }
  });

  it("у «нашего» назван ожидаемый итог", () => {
    for (const task of tasks().filter((t) => t.state === "наше")) {
      expect(task.note.length, `${task.id}: итог не назван`).toBeGreaterThan(15);
    }
  });
});

describe("сводка пересчитывается из строк", () => {
  type Row = { step: string; count: number; days: number; done: number; ours: number; waiting: number };

  function summary(): Row[] {
    const body = sectionBody("## Сводка по шагам");
    return [...body.matchAll(
      /^\|\s*(1\.[0-3])\s*\|[^|]+\|\s*(\d+)\s*\|\s*([\d,]+)\s*\|\s*([\d,]+)\s*\|\s*([\d,]+)\s*\|\s*([\d,]+)\s*\|\s*$/gm,
    )].map((m) => ({
      step: m[1],
      count: Number(m[2]),
      days: Number(m[3].replace(",", ".")),
      done: Number(m[4].replace(",", ".")),
      ours: Number(m[5].replace(",", ".")),
      waiting: Number(m[6].replace(",", ".")),
    }));
  }

  const sum = (xs: Task[]) => Number(xs.reduce((a, t) => a + t.days, 0).toFixed(1));

  it("все четыре шага в сводке", () => {
    expect(summary().map((r) => r.step)).toEqual([...STEPS]);
  });

  it("каждое число сводки совпадает со строками задач", () => {
    const all = tasks();
    for (const row of summary()) {
      const step = all.filter((t) => t.step === row.step);
      expect(row.count, `шаг ${row.step}: счёт задач`).toBe(step.length);
      expect(row.days, `шаг ${row.step}: сумма оценок`).toBe(sum(step));
      expect(row.done, `шаг ${row.step}: сделано`).toBe(
        sum(step.filter((t) => t.state === "сделано")),
      );
      expect(row.ours, `шаг ${row.step}: наше`).toBe(sum(step.filter((t) => t.state === "наше")));
      expect(row.waiting, `шаг ${row.step}: ждёт владельца`).toBe(
        sum(step.filter((t) => t.state === "ждёт владельца")),
      );
    }
  });

  it("итоговая строка совпадает с суммой шагов", () => {
    const body = sectionBody("## Сводка по шагам");
    const total = body.match(
      /^\|\s*\*\*Всего\*\*\s*\|[^|]*\|\s*(\d+)\s*\|\s*([\d,]+)\s*\|\s*([\d,]+)\s*\|\s*([\d,]+)\s*\|\s*([\d,]+)\s*\|\s*$/m,
    );
    expect(total, "итоговой строки нет").not.toBeNull();
    const all = tasks();
    expect(Number(total![1])).toBe(all.length);
    expect(Number(total![2].replace(",", "."))).toBe(sum(all));
    expect(Number(total![3].replace(",", "."))).toBe(sum(all.filter((t) => t.state === "сделано")));
    expect(Number(total![4].replace(",", "."))).toBe(sum(all.filter((t) => t.state === "наше")));
    expect(Number(total![5].replace(",", "."))).toBe(
      sum(all.filter((t) => t.state === "ждёт владельца")),
    );
  });

  it("наша работа каждого шага укладывается в окно ТЗ", () => {
    const body = sectionBody("## Как считались оценки");
    const perMonth = body.match(/(\d+)\s+рабоч\S+\s+д\S+\s+в месяце/);
    expect(perMonth, "не назван рабочий месяц").not.toBeNull();
    const days = Number(perMonth![1]);

    const all = tasks();
    for (const step of STEPS) {
      const ours = all
        .filter((t) => t.step === step && t.state === "наше")
        .reduce((a, t) => a + t.days, 0);
      expect(ours, `шаг ${step}: наша работа не влезает в окно ТЗ`).toBeLessThanOrEqual(
        WINDOW_MONTHS[step] * days,
      );
    }
  });
});

describe("десять результатов ТЗ", () => {
  it("все десять перечислены, сданное называет существующий файл", () => {
    const body = sectionBody("## Десять результатов этапа 1");
    const rows = [...body.matchAll(/^\|\s*(\d{1,2})\s*\|([^|]+)\|\s*([^|]+?)\s*\|([^|]+)\|\s*$/gm)];
    expect(rows.map((m) => Number(m[1]))).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    for (const row of rows) {
      const state = row[3].trim();
      expect(["сдан", "не сдан"], `результат ${row[1]}: «${state}»`).toContain(state);
      if (state === "сдан") {
        const paths = pathsOf(row[4]);
        expect(paths.length, `результат ${row[1]}: сдан, а файл не назван`).toBeGreaterThan(0);
        for (const path of paths) {
          expect(existsSync(join(ROOT, path)), `результат ${row[1]}: нет ${path}`).toBe(true);
        }
      }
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
