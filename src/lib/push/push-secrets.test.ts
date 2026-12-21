// Сторож: учётные данные Firebase читает только отправитель.
//
// Повод тот же, что у `client-address-imports.test.ts`: ключ, прочитанный в
// десяти местах, рано или поздно уедет в лог, в страницу или в тело ответа.
// Сервисный аккаунт Firebase позволяет слать уведомления всем устройствам
// проекта — это не та строка, которой место в произвольном файле.

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();

/** Кому можно знать имена переменных: сам отправитель, гейт и документы. */
const ALLOWED = new Set([
  "src/lib/push/fcm.ts",
  "src/lib/push/fcm.test.ts",
  "src/lib/push/send.test.ts",
  "src/lib/push/push-secrets.test.ts",
  "src/lib/exchange/gates.ts",
  "src/lib/exchange/gates.test.ts",
]);

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".next") continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (/\.(ts|tsx)$/.test(entry)) out.push(full);
  }
  return out;
}

describe("учётные данные Firebase", () => {
  it("читаются только отправителем и гейтом", () => {
    const offenders: string[] = [];
    for (const dir of ["src", "worker", "bot", "scripts"]) {
      for (const file of walk(join(ROOT, dir))) {
        const rel = file.slice(ROOT.length + 1);
        if (ALLOWED.has(rel)) continue;
        if (/\bFCM_(PROJECT_ID|CLIENT_EMAIL|PRIVATE_KEY)\b/.test(readFileSync(file, "utf8"))) {
          offenders.push(rel);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("сам токен устройства наружу не отдаёт ни один маршрут", () => {
    // Перечень устройств отдаёт имя и платформу; токен остаётся в базе, иначе
    // чужая вкладка, однажды прочитавшая ответ, сможет слать уведомления от нас.
    const routes = walk(join(ROOT, "src/app/api/v1/push"));
    expect(routes.length).toBeGreaterThan(0);
    for (const file of routes) {
      const source = readFileSync(file, "utf8");
      expect(source, file).not.toMatch(/token:\s*true/);
    }
  });
});
