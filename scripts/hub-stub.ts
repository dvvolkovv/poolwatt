#!/usr/bin/env tsx
// Подставной узел хаба по HTTP — задача 1.2.3 этапа 1 единого ТЗ.
//
// Тот же обработчик, что у `src/lib/emsp/testing/hub-stub.ts`, выставленный
// наружу настоящим сокетом. Нужен для двух дел:
//
//   * репетиции девяти сценариев сертификации Hubject, пока доступа к
//     испытательной среде нет: обмен виден строками, тела — настоящие;
//   * проб, которые должны пройти через сокет, а не через подменённый `fetch`.
//
// **Слушает только 127.0.0.1, и ключа «слушать всё» у него нет.** Узел
// отвечает согласием на любую команду старта зарядки; доступный из сети, он
// стал бы хабом, которым может назваться кто угодно, — та же беда, что с
// `next start` на `*:3000` в декабре.
//
// Базы не трогает: отвечает телами генератора и ничего не хранит.
//
// Запуск:
//   npx tsx scripts/hub-stub.ts --port=3105 --evses=1000 --spoil=0.02

import { createServer } from "node:http";

import { OICP_MODULES, type OicpModule, endpointFor } from "@/lib/emsp/oicp/endpoints";
import { createHubStub } from "@/lib/emsp/testing/hub-stub";

function flag(name: string, fallback: number): number {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? Number(hit.split("=")[1]) : fallback;
}

function text(name: string, fallback: string): string {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  return hit ? String(hit.split("=").slice(1).join("=")) : fallback;
}

const HOST = "127.0.0.1";
const port = flag("port", 3105);
const providerId = text("provider", "SK-PWT");

const stub = createHubStub({
  plan: {
    evses: flag("evses", 1_000),
    operators: flag("operators", 4),
    evsesPerPool: flag("pool", 2),
    spoilRate: flag("spoil", 0),
    unknownPlugRate: flag("unknown-plugs", 0),
    unknownStatusRate: flag("unknown-statuses", 0),
  },
});

/** Путь модуля в боевой таблице адресов: подставной узел своих путей не выдумывает. */
function pathsOf(): Map<string, OicpModule> {
  const env = { HUB_OICP_URL: "https://service-qa.hubject.com", EMSP_PROVIDER_ID: providerId };
  const map = new Map<string, OicpModule>();
  for (const candidate of OICP_MODULES) {
    map.set(new URL(endpointFor(candidate, env)).pathname, candidate);
  }
  return map;
}

const routes = pathsOf();

const server = createServer((request, response) => {
  const url = new URL(request.url ?? "/", `http://${HOST}:${port}`);
  const target = routes.get(url.pathname);

  if (!target || request.method !== "POST") {
    console.log(`404 ${request.method} ${url.pathname}`);
    response.writeHead(404, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: "not an OICP endpoint" }));
    return;
  }

  const chunks: Buffer[] = [];
  request.on("data", (chunk: Buffer) => chunks.push(chunk));
  request.on("end", () => {
    const raw = Buffer.concat(chunks).toString("utf8");
    let body: unknown = null;
    try {
      body = raw ? JSON.parse(raw) : null;
    } catch {
      body = raw;
    }

    const answer = stub.handle(target, body, url.toString());
    console.log(`${answer.httpStatus} ${target} (${raw.length} байт)`);

    if (answer.silent) return; // не отвечаем вовсе — проба обрыва по сроку
    if (answer.raw !== undefined) {
      response.writeHead(answer.httpStatus, { "content-type": "text/html" });
      response.end(answer.raw);
      return;
    }
    response.writeHead(answer.httpStatus, { "content-type": "application/json" });
    response.end(JSON.stringify(answer.body));
  });
});

server.listen(port, HOST, () => {
  console.log(`Подставной узел хаба: http://${HOST}:${port}, провайдер ${providerId}`);
  for (const [path, candidate] of routes) console.log(`  ${candidate} → ${path}`);
});
