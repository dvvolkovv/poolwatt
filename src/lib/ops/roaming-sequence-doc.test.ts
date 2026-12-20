// Сторож документа «Диаграммы последовательности роуминга»
// (`docs/integration/roaming-sequences.md`, результат 5 этапа 1 единого ТЗ).
//
// Картинка устаревает тише текста: переставленную стрелку не видно на ревью
// так, как видно переписанный абзац, — а по картинке пишут код. Поэтому
// каждая диаграмма здесь **исполняется**: строка «Прогон» под ней перечисляет
// события машины состояний, сторож гонит их через настоящий `applyEvent` и
// сверяет с картинкой и состояния, и деньги.
//
// Главное, что из этого выходит: нарисовать списание до CDR нельзя. Машина
// такого действия на этом переходе не выдаёт, и диаграмма с ним валит прогон.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { OICP_MODULES } from "@/lib/emsp/oicp/endpoints";
import { STATUS_MAX_AGE_MS } from "@/lib/emsp/freshness";
import {
  CDR_DELAY_NOTICE_MS,
  CDR_ESCALATION_MS,
  START_TIMEOUT_MS,
  applyEvent,
  dueActions,
  type MoneyAction,
  type RoamingSessionEvent,
  type RoamingSessionState,
} from "@/lib/emsp/session-state";

const ROOT = process.cwd();
const DOC = join(ROOT, "docs/integration/roaming-sequences.md");
const doc = existsSync(DOC) ? readFileSync(DOC, "utf8") : "";

const SECTIONS = [
  "## Рамки и как читать",
  "## Участники",
  "## Сценарий A. Зарядка из приложения",
  "## Сценарий B. Зарядка по RFID-карте Poolwatt",
  "## Исключение 1. Станция не ответила за 60 секунд",
  "## Исключение 2. Станция отказала в старте",
  "## Исключение 3. Холд исчерпан на 100 %",
  "## Исключение 4. CDR не пришёл 24 и 48 часов",
  "## Исключение 5. CDR больше холда",
  "## Исключение 6. Второй CDR с тем же номером",
  "## Исключение 7. Хаб не ответил на команду",
  "## Исключение 8. Спор по сумме",
  "## Общие правила",
  "## Чего ещё нет",
];

/** Разделы, у которых обязана быть диаграмма: сценарии и исключения. */
const SCENARIOS = SECTIONS.filter(
  (s) => s.startsWith("## Сценарий") || s.startsWith("## Исключение"),
);

/** Закрытый словарь участников. Десятый молча появляется от опечатки в стрелке. */
const PARTICIPANTS = [
  "Водитель",
  "Приложение",
  "Бэкенд",
  "Ядро",
  "Адаптер",
  "Хаб",
  "Станция",
  "Эквайринг",
  "Воркер",
  "Журнал",
] as const;

function sectionBody(heading: string): string {
  const start = doc.indexOf(heading);
  if (start < 0) return "";
  const rest = doc.slice(start + heading.length);
  const next = rest.search(/^## /m);
  return next < 0 ? rest : rest.slice(0, next);
}

function diagramOf(body: string): string {
  const match = body.match(/```mermaid\n([\s\S]*?)```/);
  return match ? match[1] : "";
}

type Trace = { start: RoamingSessionState; events: RoamingSessionEvent[] };

/** `*Прогон:* `STARTING` → `startAccepted` → …` */
function traceOf(body: string): Trace | null {
  const line = body.split("\n").find((l) => l.trim().startsWith("*Прогон:*"));
  if (!line) return null;
  const tokens = [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
  if (tokens.length === 0) return null;
  return {
    start: tokens[0] as RoamingSessionState,
    events: tokens.slice(1) as RoamingSessionEvent[],
  };
}

/** Состояния по порядку, подряд идущие повторы схлопнуты. */
function replay(trace: Trace): { states: RoamingSessionState[]; money: MoneyAction[] } {
  const states: RoamingSessionState[] = [trace.start];
  const money: MoneyAction[] = [];
  let state = trace.start;
  for (const event of trace.events) {
    const next = applyEvent(state, event);
    state = next.state;
    if (states[states.length - 1] !== state) states.push(state);
    if (next.money !== "none") money.push(next.money);
  }
  return { states, money };
}

function noteStates(diagram: string): string[] {
  return [...diagram.matchAll(/^\s*Note over Ядро:\s*([A-Z_]+)\s*$/gm)].map((m) => m[1]);
}

function moneyCalls(diagram: string): string[] {
  return [...diagram.matchAll(/->>?\+?Эквайринг:\s*([A-Za-z]+)\(/g)].map((m) => m[1]);
}

describe("документ диаграмм последовательности", () => {
  it("существует", () => {
    expect(existsSync(DOC)).toBe(true);
  });

  it("содержит все четырнадцать разделов", () => {
    for (const heading of SECTIONS) expect(doc, heading).toContain(heading);
  });

  it("не называет разделов сверх этих четырнадцати", () => {
    const headings = [...doc.matchAll(/^## .+$/gm)].map((m) => m[0]);
    expect(headings).toEqual(SECTIONS);
  });

  it("говорит в начале, что сценарии сегодня не исполнимы до конца", () => {
    const body = sectionBody("## Рамки и как читать");
    expect(body).toContain("HUB_ROAMING");
    expect(body).toMatch(/эквайринг/i);
  });
});

describe("диаграммы", () => {
  it.each(SCENARIOS)("%s — ровно одна диаграмма мермейда", (heading) => {
    const body = sectionBody(heading);
    const blocks = [...body.matchAll(/```mermaid/g)];
    expect(blocks).toHaveLength(1);
    expect(diagramOf(body).trim().startsWith("sequenceDiagram")).toBe(true);
  });

  it.each(SCENARIOS)("%s — у каждой стрелки объявленный участник", (heading) => {
    const diagram = diagramOf(sectionBody(heading));
    const declared = new Set(
      [...diagram.matchAll(/^\s*participant\s+(\S+)/gm)].map((m) => m[1]),
    );
    for (const name of declared) expect(PARTICIPANTS).toContain(name);

    const used = new Set<string>();
    // Имя участника — слово; дефис в начале стрелки к имени не относится.
    const ARROW = /^\s*([\wА-Яа-яЁё]+)\s*(?:--?>>|--?\)|--?x)\s*([\wА-Яа-яЁё]+)\s*:/gm;
    for (const m of diagram.matchAll(ARROW)) {
      used.add(m[1]);
      used.add(m[2]);
    }
    for (const m of diagram.matchAll(/^\s*Note over ([^:]+):/gm)) {
      for (const name of m[1].split(",")) used.add(name.trim());
    }
    for (const name of used) {
      expect(declared, `${heading}: участник ${name} не объявлен`).toContain(name);
    }
  });
});

describe("прогон машины состояний под каждой диаграммой", () => {
  it.each(SCENARIOS)("%s — состояния картинки совпадают с applyEvent", (heading) => {
    const body = sectionBody(heading);
    const trace = traceOf(body);
    expect(trace, `${heading}: нет строки «Прогон»`).not.toBeNull();
    const { states } = replay(trace!);
    expect(noteStates(diagramOf(body))).toEqual(states);
  });

  it.each(SCENARIOS)("%s — деньги картинки совпадают с машиной", (heading) => {
    const body = sectionBody(heading);
    const trace = traceOf(body)!;
    const { money } = replay(trace);

    // `hold` — единственное действие до первого события машины: он случается
    // перед StartSession, поэтому его ждут ровно там, где сеанс только
    // рождается.
    const expected = new Set<string>(money);
    if (trace.start === "STARTING") expected.add("hold");

    expect(new Set(moneyCalls(diagramOf(body)))).toEqual(expected);
  });

  it("ни одна диаграмма не рисует списание раньше CDR", () => {
    for (const heading of SCENARIOS) {
      const body = sectionBody(heading);
      const diagram = diagramOf(body);
      if (!moneyCalls(diagram).includes("capture")) continue;
      expect(diagram, `${heading}: capture без CDR`).toMatch(/CDR/);
    }
  });

  it("возврата по спору ни одна диаграмма не рисует: машина его не выдаёт", () => {
    for (const heading of SCENARIOS) {
      expect(
        moneyCalls(diagramOf(sectionBody(heading))),
        `${heading}: refund нарисован стрелкой`,
      ).not.toContain("refund");
    }
  });
});

describe("сроки названы числами из кода", () => {
  const UNITS: Record<string, number> = { "секунд": 1_000, "час": 3_600_000 };

  /** Таблица «Сроки» раздела «Общие правила»: имя константы → значение. */
  function declaredTimeouts(): Record<string, number> {
    const body = sectionBody("## Общие правила");
    const out: Record<string, number> = {};
    for (const m of body.matchAll(/\|\s*`([A-Z_]+)`\s*\|\s*(\d+)\s+(секунд|час)\S*\s*\|/g)) {
      out[m[1]] = Number(m[2]) * UNITS[m[3]];
    }
    return out;
  }

  it("все четыре константы названы и совпадают с кодом", () => {
    expect(declaredTimeouts()).toEqual({
      START_TIMEOUT_MS,
      CDR_DELAY_NOTICE_MS,
      CDR_ESCALATION_MS,
      STATUS_MAX_AGE_MS,
    });
  });

  it("исключение про 24 и 48 часов рисует то, что выдаёт dueActions", () => {
    const body = sectionBody("## Исключение 4. CDR не пришёл 24 и 48 часов");
    const since = new Date("2026-12-20T00:00:00.000Z");
    const at = (ms: number) => dueActions({ state: "COMPLETED", since }, new Date(since.getTime() + ms));

    expect(at(CDR_DELAY_NOTICE_MS + 1)).toEqual(["notifyDelay"]);
    expect(at(CDR_ESCALATION_MS + 1)).toEqual(["notifyDelay", "askHub"]);
    for (const action of ["notifyDelay", "askHub"]) {
      expect(body, `в диаграмме нет ${action}`).toContain(action);
    }
    // Холд до CDR не отпускается — об этом в разделе сказано прямо.
    expect(body).toMatch(/холд/i);
  });
});

describe("сверка с деревом", () => {
  it("называет только настоящие модули OICP", () => {
    const named = new Set(
      [...doc.matchAll(/`((?:pull|push|authorizeRemote)[A-Za-z]+)`/g)].map((m) => m[1]),
    );
    for (const name of named) {
      expect(OICP_MODULES, `модуля ${name} нет в коде`).toContain(name);
    }
    expect(named.size).toBeGreaterThan(0);
  });

  it("называет только настоящие адреса приложения", () => {
    const openapi = JSON.parse(
      readFileSync(join(ROOT, "docs/integration/charging-openapi.json"), "utf8"),
    ) as { paths: Record<string, unknown> };
    const paths = new Set(Object.keys(openapi.paths));
    // Хотя бы один отрезок после `/charging`: иначе в сеть попадает путь
    // каталога `src/app/api/v1/charging/` из таблицы участников.
    const named = new Set(
      [...doc.matchAll(/\/v1\/charging(?:\/[A-Za-z0-9{}_-]+)+/g)].map((m) => m[0]),
    );
    for (const path of named) {
      expect(paths, `адреса ${path} нет в OpenAPI`).toContain(path);
    }
    expect(named.size).toBeGreaterThan(0);
  });

  it("перечень кодов отказа совпадает с серверными действиями в обе стороны", () => {
    const src = readFileSync(
      join(ROOT, "src/app/[locale]/app/roaming/actions.ts"),
      "utf8",
    );
    const start = src.indexOf("export type RoamingFailure");
    const block = src.slice(start, src.indexOf(";", start));
    const inCode = new Set([...block.matchAll(/"([A-Z_]+)"/g)].map((m) => m[1]));

    const body = sectionBody("## Общие правила");
    const inDoc = new Set([...body.matchAll(/^- `([A-Z_]+)`\s+—/gm)].map((m) => m[1]));

    expect(inDoc).toEqual(inCode);
  });

  it("у каждой строки «чего ещё нет» названа причина", () => {
    const body = sectionBody("## Чего ещё нет");
    const items = [...body.matchAll(/^- \*\*(.+?)\*\*(.*)$/gm)];
    expect(items.length).toBeGreaterThanOrEqual(4);
    for (const item of items) {
      expect(item[2], `строка «${item[1]}» без причины`).toMatch(/—|: /);
      expect(item[2].length, `строка «${item[1]}» без причины`).toBeGreaterThan(20);
    }
  });
});
