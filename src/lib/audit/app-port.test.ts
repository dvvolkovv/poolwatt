// Порт приложения снаружи закрыт — ред. 7 §1.
//
// Правило адреса клиента (`client-address.ts`) верит последнему элементу
// X-Forwarded-For только потому, что сокет любого запроса к сайту — петля:
// снаружи до приложения можно дойти лишь через nginx. Держит это одна строка
// запуска, `next start -H 127.0.0.1`; без неё запрос с подделанным заголовком
// пришёл бы прямо на :3000, и журнал записал бы выдуманный адрес.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();

describe("приложение слушает только петлю", () => {
  it("npm start поднимает next на 127.0.0.1", () => {
    const pkg = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    expect(pkg.scripts.start).toMatch(/^next start\b/);
    expect(pkg.scripts.start).toMatch(/(?:-H|--hostname)\s+127\.0\.0\.1\b/);
  });

  it("pm2 не подменяет адрес и не запускает next в обход npm start", () => {
    const eco = readFileSync(join(ROOT, "ecosystem.config.js"), "utf8");
    expect(eco).not.toMatch(/0\.0\.0\.0|--hostname|\s-H\s/);
    expect(eco).not.toMatch(/HOSTNAME\s*:/);
  });
});
