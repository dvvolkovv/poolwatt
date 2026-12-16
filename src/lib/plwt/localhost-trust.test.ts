// Пункт 5 раздела 5.0 поручения: «ни один прочий маршрут не меняет поведения
// от отсутствия X-Forwarded-For».
//
// Это утверждение о всём сайте, а не об одном файле, поэтому и проверяется
// обходом исходников. Правило простое: заголовки, по которым видно, был ли
// прокси, читает ровно один файл — тот, который сторожит служебный API
// оракула. Если завтра кто-то решит «пустим локальный запрос без пароля», тест
// упадёт и заставит это обсудить.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(process.cwd(), "src");

/**
 * Места, которым эти заголовки знать положено: сторож API оракула — он по ним
 * решает, — и адрес клиента для журналов ред. 7, который их только переписывает
 * в строку журнала и прав по ним не даёт (`lib/audit/client-address.ts`).
 */
const ALLOWED = new Set(["lib/plwt/oracle-auth.ts", "lib/audit/client-address.ts"]);

const PROXY_HEADER = /x-forwarded-for|x-real-ip|forwarded-?for/i;

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...sourceFiles(full));
      continue;
    }
    if (!/\.(ts|tsx)$/.test(entry)) continue;
    // Тесты про этот сторож сами называют заголовки, и это нормально.
    if (/\.test\.(ts|tsx)$/.test(entry)) continue;
    out.push(full);
  }
  return out;
}

describe("локальный адрес не даёт прав", () => {
  it("заголовки прокси читают только сторож API оракула и адрес для журнала", () => {
    const offenders = sourceFiles(ROOT)
      .filter((file) => PROXY_HEADER.test(readFileSync(file, "utf8")))
      .map((file) => relative(ROOT, file).split("\\").join("/"))
      .filter((file) => !ALLOWED.has(file));

    expect(offenders).toEqual([]);
  });

  it("сторож, которому положено, на месте", () => {
    const guard = readFileSync(join(ROOT, "lib/plwt/oracle-auth.ts"), "utf8");
    expect(PROXY_HEADER.test(guard)).toBe(true);
  });
});
