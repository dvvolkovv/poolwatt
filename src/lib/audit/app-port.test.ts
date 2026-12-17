// Порт приложения снаружи закрыт — ред. 7 §1.
//
// Правило адреса клиента (`client-address.ts`) верит последнему элементу
// X-Forwarded-For только потому, что сокет любого запроса к сайту — петля:
// снаружи до приложения можно дойти лишь через nginx. Держит это одна строка
// запуска, `next start -H 127.0.0.1`; без неё запрос с подделанным заголовком
// пришёл бы прямо на :3000, и журнал записал бы выдуманный адрес.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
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

  it("poolwatt-web в pm2 — строго через npm start (ревью 7b, Б5)", () => {
    const require = createRequire(join(ROOT, "package.json"));
    const eco = require(join(ROOT, "ecosystem.config.js")) as {
      apps: Array<{ name: string; script?: string; args?: string | string[] }>;
    };
    const web = eco.apps.find((app) => app.name === "poolwatt-web");
    expect(web, "poolwatt-web в ecosystem.config.js").toBeDefined();
    const args = Array.isArray(web!.args) ? web!.args.join(" ") : (web!.args ?? "");
    const viaNpmStart = web!.script === "npm" && args.trim() === "start";
    const explicitLoopback = /next/.test(web!.script ?? "") && /(?:-H|--hostname)\s+127\.0\.0\.1\b/.test(args);
    expect(viaNpmStart || explicitLoopback).toBe(true);
  });

  it("pm2 не подменяет адрес и не запускает next в обход npm start", () => {
    const eco = readFileSync(join(ROOT, "ecosystem.config.js"), "utf8");
    expect(eco).not.toMatch(/0\.0\.0\.0|--hostname|\s-H\s/);
    expect(eco).not.toMatch(/HOSTNAME\s*:/);
  });
});
