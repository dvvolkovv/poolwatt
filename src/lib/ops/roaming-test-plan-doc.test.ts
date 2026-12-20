// Сторож документа «План тестирования роуминга»
// (`docs/integration/roaming-test-plan.md`, результат 9 этапа 1 единого ТЗ).
//
// План тестирования врёт раньше всех прочих документов и врёт в одну сторону:
// он обещает покрытие, которого нет. Поэтому здесь нет ни одной проверки «в
// документе написано слово»: каждая названная проверка обязана существовать
// файлом, каждый файл тестов шлюза обязан быть назван, а критерий приёмки,
// помеченный покрытым, обязан назвать тот файл, который его покрывает.
//
// Отдельно сверяются команды прогона. В декабре прогон по умолчанию смотрел на
// боевую базу и завёл там живые фикстуры с паролем из публичного репозитория;
// план, который советует такую команду, опаснее отсутствия плана.

import { existsSync, readFileSync } from "node:fs";
import { readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const DOC = join(ROOT, "docs/integration/roaming-test-plan.md");
const doc = existsSync(DOC) ? readFileSync(DOC, "utf8") : "";

const SECTIONS = [
  "## Рамки и как читать",
  "## Что уже покрыто автотестами",
  "## Критерии приёмки восьми историй",
  "## Сценарии сертификации хаба",
  "## Нагрузочные тесты",
  "## Сценарии e2e на восемь экранов",
  "## Окружения и данные",
  "## Как прогонять",
  "## Критерии выхода по шагам 1.0–1.3",
  "## Чего ещё нет",
];

function sectionBody(heading: string): string {
  const start = doc.indexOf(heading);
  if (start < 0) return "";
  const rest = doc.slice(start + heading.length);
  const next = rest.search(/^## /m);
  return next < 0 ? rest : rest.slice(0, next);
}

/** Все файлы тестов шлюза в дереве. */
function gatewayTestFiles(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
      if (entry.isDirectory()) walk(`${dir}/${entry.name}`);
      else if (entry.name.endsWith(".test.ts")) out.push(`${dir}/${entry.name}`);
    }
  };
  walk("src/lib/emsp");
  return out.sort();
}

/** Пути тестов, названные в документе. */
function pathsInDoc(): string[] {
  return [
    ...new Set(
      [...doc.matchAll(/`((?:src|tests)\/[A-Za-z0-9/._[\]-]+\.(?:test|spec)\.ts)`/g)].map(
        (m) => m[1],
      ),
    ),
  ].sort();
}

describe("документ плана тестирования", () => {
  it("существует", () => {
    expect(existsSync(DOC)).toBe(true);
  });

  it("содержит все десять разделов", () => {
    for (const heading of SECTIONS) expect(doc, heading).toContain(heading);
  });

  it("не называет разделов сверх этих десяти", () => {
    expect([...doc.matchAll(/^## .+$/gm)].map((m) => m[0])).toEqual(SECTIONS);
  });

  it("говорит, почему сертификацию нельзя начать сегодня", () => {
    const body = sectionBody("## Рамки и как читать");
    expect(body).toContain("HUB_ROAMING");
    expect(body).toMatch(/cryptoAcquiringOpen|эквайринг/);
  });
});

describe("покрытие сверяется с деревом в обе стороны", () => {
  it("каждый названный файл тестов существует", () => {
    for (const path of pathsInDoc()) {
      expect(existsSync(join(ROOT, path)), `названного файла нет: ${path}`).toBe(true);
    }
    expect(pathsInDoc().length).toBeGreaterThan(20);
  });

  it("каждый файл тестов шлюза назван в документе", () => {
    const named = new Set(pathsInDoc());
    for (const path of gatewayTestFiles()) {
      expect(named, `файл ${path} не назван в плане`).toContain(path);
    }
  });

  it("счёт файлов в документе совпадает с деревом", () => {
    const body = sectionBody("## Что уже покрыто автотестами");
    const match = body.match(/(\d+)\s+файл/);
    expect(match, "в разделе не назван счёт файлов").not.toBeNull();
    expect(Number(match![1])).toBe(gatewayTestFiles().length);
  });
});

describe("критерии приёмки восьми историй", () => {
  type Row = { n: number; story: string; checked: string; covered: string };

  function rows(): Row[] {
    const body = sectionBody("## Критерии приёмки восьми историй");
    return [...body.matchAll(/^\|\s*(\d)\s*\|([^|]+)\|([^|]+)\|([^|]+)\|([^|]+)\|\s*$/gm)].map(
      (m) => ({
        n: Number(m[1]),
        story: m[2].trim(),
        checked: m[4].trim(),
        covered: m[5].trim(),
      }),
    );
  }

  it("все восемь историй ТЗ в таблице, по порядку", () => {
    expect(rows().map((r) => r.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("покрытое называет существующий файл, непокрытое — причину", () => {
    for (const row of rows()) {
      const paths = [...row.checked.matchAll(/`((?:src|tests)\/[^`]+)`/g)].map((m) => m[1]);
      if (row.covered === "нет") {
        expect(paths, `история ${row.n}: «нет», а файл назван`).toHaveLength(0);
        expect(row.checked, `история ${row.n}: «нет» без причины`).toMatch(/^нечем — /);
        expect(row.checked.length, `история ${row.n}: причина слишком коротка`).toBeGreaterThan(
          25,
        );
      } else {
        expect(["да", "частично"], `история ${row.n}: исход «${row.covered}»`).toContain(
          row.covered,
        );
        expect(paths.length, `история ${row.n}: покрыто, а файл не назван`).toBeGreaterThan(0);
        for (const path of paths) {
          expect(existsSync(join(ROOT, path)), `история ${row.n}: нет файла ${path}`).toBe(true);
        }
      }
    }
  });
});

describe("команды прогона безопасны", () => {
  function commands(): string[] {
    const body = sectionBody("## Как прогонять");
    const blocks = [...body.matchAll(/```bash\n([\s\S]*?)```/g)].map((m) => m[1]);
    expect(blocks.length, "в разделе нет ни одной команды").toBeGreaterThan(0);
    return blocks;
  }

  it("ни одна команда не смотрит на боевой адрес и боевую базу", () => {
    for (const block of commands()) {
      expect(block, "команда смотрит на боевой адрес").not.toMatch(
        /https:\/\/poolwatt\.com|PUBLIC_BASE_URL=.?https/,
      );
      if (/vitest/.test(block)) {
        expect(block, "прогон vitest без подмены базы").toContain("poolwatt_test");
      }
      if (/playwright/.test(block)) {
        for (const name of ["E2E_DATABASE_URL", "PUBLIC_BASE_URL", "E2E_PASSWORD"]) {
          expect(block, `прогон e2e без ${name}`).toContain(name);
        }
      }
    }
  });

  it("сказано, что прогон с базой — не на боевом боксе", () => {
    const body = sectionBody("## Окружения и данные");
    expect(body).toContain("poolwatt_test");
    expect(body).toMatch(/не на боевом|отдельн\w+ машин/);
  });
});

describe("нефункциональные пороги названы числами ТЗ", () => {
  it("все четыре порога названы в ссылке на ТЗ, до таблицы проб", () => {
    const body = sectionBody("## Нагрузочные тесты");
    // Именно в тексте, а не в таблице: иначе порог переписывают словами
    // («до десятка в секунду»), а число остаётся жить в строке пробы.
    const intro = body.slice(0, body.indexOf("\n|"));
    expect(intro).toMatch(/нефункциональных требований ТЗ/);
    for (const figure of ["99,9", "1 млн", "100 обновлений", "1 с"]) {
      expect(intro, `порога «${figure}» нет в ссылке на ТЗ`).toContain(figure);
    }
  });
});

describe("e2e восьми экранов", () => {
  /** Исходы, которые вообще бывают у сценария экрана. */
  const OUTCOMES = ["не написан", "написан, не прогнан", "прогнан"];

  type ScreenRow = { n: number; what: string; file: string; outcome: string };

  function screenRows(): ScreenRow[] {
    const body = sectionBody("## Сценарии e2e на восемь экранов");
    return [
      ...body.matchAll(/^\|\s*(\d)\.\s*([^|]+)\|([^|]+)\|([^|]+)\|([^|]+)\|\s*$/gm),
    ].map((m) => ({
      n: Number(m[1]),
      what: m[3].trim(),
      file: m[4].trim(),
      outcome: m[5].trim(),
    }));
  }

  it("все восемь экранов перечислены по порядку", () => {
    expect(screenRows().map((r) => r.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("исход назван одним из известных слов", () => {
    for (const row of screenRows()) {
      expect(OUTCOMES, `экран ${row.n}: исход «${row.outcome}»`).toContain(row.outcome);
    }
  });

  it("написанный сценарий назван файлом, и файл существует", () => {
    // Написанный сценарий без файла — то же самое обещание покрытия, ради
    // которого этот сторож и стоит.
    for (const row of screenRows()) {
      if (row.outcome === "не написан") {
        expect(row.file, `экран ${row.n}: «не написан», а файл назван`).not.toMatch(/`/);
        continue;
      }
      const paths = [...row.file.matchAll(/`(tests\/e2e\/[^`]+)`/g)].map((m) => m[1]);
      expect(paths.length, `экран ${row.n}: написан, а файл не назван`).toBe(1);
      expect(existsSync(join(ROOT, paths[0]!)), `экран ${row.n}: нет файла ${paths[0]}`).toBe(
        true,
      );
    }
  });

  it("каждый файл сценария экранов назван в документе ровно у своего экрана", () => {
    const named = new Set(screenRows().map((r) => r.file.replace(/`/g, "")));
    const onDisk = readdirSync(join(ROOT, "tests/e2e"))
      .filter((name) => /^roaming-[a-z]+\.mobile\.spec\.ts$/.test(name))
      .map((name) => `tests/e2e/${name}`);
    for (const path of onDisk) {
      expect(named, `файл ${path} не назван в плане`).toContain(path);
    }
  });

  it("сказано, что прогона на этом боксе не было", () => {
    const body = sectionBody("## Сценарии e2e на восемь экранов");
    // Кириллица не попадает в `\w`, поэтому слово проверяется корнем.
    expect(body).toContain("не прогон");
    expect(body).toContain("poolwatt_test");
  });

  it("существующий сценарий роуминга назван тем, что он есть", () => {
    const body = sectionBody("## Сценарии e2e на восемь экранов");
    expect(existsSync(join(ROOT, "tests/e2e/roaming.spec.ts"))).toBe(true);
    expect(body).toContain("tests/e2e/roaming.spec.ts");
    expect(body).toMatch(/§8|коридор/);
  });
});

describe("чего ещё нет", () => {
  it("у каждой строки названа причина", () => {
    const body = sectionBody("## Чего ещё нет");
    const items = [...body.matchAll(/^- \*\*(.+?)\*\*(.*)$/gm)];
    expect(items.length).toBeGreaterThanOrEqual(4);
    for (const item of items) {
      expect(item[2], `строка «${item[1]}» без причины`).toMatch(/—|: /);
      expect(item[2].length, `строка «${item[1]}» без причины`).toBeGreaterThan(20);
    }
  });
});
