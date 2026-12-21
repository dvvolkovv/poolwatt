// Сторож расписания шлюза eMSP — задачи 1.1.9 и 1.1.10 этапа 1.
//
// Весь смысл этих задач в одной строке: выгрузки и сроки **зовутся**. Функция,
// написанная и покрытая тестами, но не стоящая в расписании, выглядит в
// документах сделанной и не делает ничего — ровно так шлюз и прожил с 19 по 20
// декабря. Поэтому здесь проверяется не поведение, а наличие вызова.

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const worker = readFileSync(join(ROOT, "worker/index.ts"), "utf8");

/** Выражения cron и то, что в них зовётся. */
function schedules(): { expression: string; body: string }[] {
  const out: { expression: string; body: string }[] = [];
  const re = /cron\.schedule\("([^"]+)",\s*\(\)\s*=>\s*\{([\s\S]*?)\n  \}\)/g;
  for (const match of worker.matchAll(re)) {
    out.push({ expression: match[1], body: match[2] });
  }
  return out;
}

function scheduleOf(call: string): string | null {
  return schedules().find((item) => item.body.includes(call))?.expression ?? null;
}

describe("расписание шлюза eMSP", () => {
  it("выражений cron в воркере больше десятка — разбор не развалился", () => {
    expect(schedules().length).toBeGreaterThan(8);
  });

  it("сроки сеанса зовутся каждую минуту: порог ТЗ — 60 секунд", () => {
    expect(scheduleOf("runRoamingDeadlines()")).toBe("* * * * *");
  });

  it("состояния точек — каждые пять минут, как просит ТЗ", () => {
    expect(scheduleOf("runRoamingStatusSync()")).toBe("*/5 * * * *");
  });

  it("станции и цены — раз в сутки", () => {
    const expression = scheduleOf("runRoamingCatalogueSync()");
    expect(expression).not.toBeNull();
    // Суточное выражение: «минута час * * *», без звёздочек в первых двух полях.
    expect(expression).toMatch(/^\d+ \d+ \* \* \*$/);
  });

  it("суточная выгрузка зовёт обе: станции и цены", () => {
    const start = worker.indexOf("export async function runRoamingCatalogueSync");
    const body = worker.slice(start, worker.indexOf("\n}", start));
    expect(body).toContain("pullCatalogue(");
    expect(body).toContain("pullPricing(");
    // Порядок важен: тариф, которого нет в каталоге, привязывать не к чему.
    expect(body.indexOf("pullCatalogue(")).toBeLessThan(body.indexOf("pullPricing("));
  });

  it("обе выгрузки при закрытом гейте не ходят никуда", () => {
    for (const name of ["runRoamingCatalogueSync", "runRoamingStatusSync"]) {
      const start = worker.indexOf(`export async function ${name}`);
      const body = worker.slice(start, worker.indexOf("\n}", start));
      expect(body, name).toContain("if (!hubRoamingOpen()) return;");
    }
  });

  it("итоговая строка лога называет все четыре прогона", () => {
    const line = worker.slice(worker.indexOf("schedules registered:"));
    for (const what of [
      "roaming deadlines",
      "roaming stop commands",
      "roaming statuses",
      "roaming catalogue",
    ]) {
      expect(line, what).toContain(what);
    }
  });

  it("команда остановки при закрытом гейте никуда не ходит", () => {
    // Прогон живёт в адаптере: ядро шлюза знает про протокол ровно один раз.
    const source = readFileSync(join(ROOT, "src/lib/emsp/oicp/stop-commands.ts"), "utf8");
    expect(source).toContain("if (!hubRoamingOpen(env)) return report;");
    // Решение «кому слать» остаётся у ядра, а не переписывается здесь заново.
    expect(source).toContain("pendingActions");
  });
});
