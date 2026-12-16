// Пункт 2 дополнения к поручению PLWT от 2026-12-16: пароль сотрудника в
// браузерном тесте терминала берётся из окружения и нигде не записан.
//
// Почему это сторож, а не просто правка: тест заводит свою учётку на той базе,
// на которую смотрит сборка, и пароль из исходника превращается в живой пароль
// живой учётки на всё время прогона. Репозиторий публичный, поэтому такой
// пароль знают все. Если завтра кто-то впишет его обратно «чтобы прогон не
// пропускался», тест упадёт и заставит это обсудить.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SPEC = join(process.cwd(), "tests/e2e/plwt-terminal.spec.ts");
const source = readFileSync(SPEC, "utf8");

describe("пароль сотрудника в тесте терминала PLWT", () => {
  it("не записан в исходнике", () => {
    // Любое присваивание пароля строковым литералом — это и есть пароль в коде.
    const literals = source.match(/password:\s*["'`][^"'`]/g) ?? [];
    expect(literals).toEqual([]);
    expect(source).not.toContain("Pass1234");
  });

  it("берётся из E2E_PLWT_PASSWORD и без значения по умолчанию", () => {
    expect(source).toContain("process.env.E2E_PLWT_PASSWORD");
    // `?? "…"` рядом с переменной вернул бы пароль из кода через заднюю дверь.
    expect(source).not.toMatch(/E2E_PLWT_PASSWORD\s*(\?\?|\|\|)\s*["'`]/);
  });

  it("без переменной прогон пропускается, а не падает и не входит", () => {
    expect(source).toMatch(/test\.skip\(\s*!\s*(STAFF_PASSWORD|password)/);
  });
});
