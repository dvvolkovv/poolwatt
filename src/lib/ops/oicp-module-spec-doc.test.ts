// Сторож документа «Спецификация модулей OICP 2.3»
// (`docs/integration/oicp-module-spec.md`, результат 3 этапа 1 единого ТЗ).
//
// Спецификация протокола устаревает быстрее любого другого документа: поле
// переименовали в коде, а в документе оно живёт годами — и по нему чужая
// сторона сверяет свою реализацию. Поэтому документ сверяется с деревом в обе
// стороны, а примеры JSON не просто читаются глазами: каждый пропускается
// через ту самую функцию адаптера, которая его разбирает в бою.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { readAcknowledgement, buildRemoteStart, buildRemoteStop } from "@/lib/emsp/oicp/commands";
import { OICP_MODULES } from "@/lib/emsp/oicp/endpoints";
import {
  evseDataRecordsOf,
  evsePricingOf,
  evseStatusRecordsOf,
  pricingProductDataOf,
} from "@/lib/emsp/oicp/envelope";
import { statusOf, toCatalogue } from "@/lib/emsp/oicp/evse-data";
import { readChargingNotification } from "@/lib/emsp/oicp/notifications";
import { toTariffs } from "@/lib/emsp/oicp/pricing";
import { toMeasuredCdr } from "@/lib/emsp/oicp/cdr";
import { buildPushAuthenticationData, evcoIdFor } from "@/lib/emsp/oicp/tokens";

const ROOT = process.cwd();
const DOC = join(ROOT, "docs/integration/oicp-module-spec.md");
const doc = existsSync(DOC) ? readFileSync(DOC, "utf8") : "";

const SECTIONS = [
  "## Рамки и как читать",
  "## Versions, Credentials",
  "## Hub Client Info",
  "## Locations",
  "## Tariffs",
  "## Tokens",
  "## Commands",
  "## Sessions",
  "## CDRs",
  "## Charging Profiles и команды шага 1.4",
  "## Общие правила обмена",
  "## Чего ещё нет",
];

describe("документ спецификации модулей OICP", () => {
  it("существует", () => {
    expect(existsSync(DOC)).toBe(true);
  });

  it("содержит все двенадцать разделов", () => {
    for (const heading of SECTIONS) expect(doc, heading).toContain(heading);
  });

  it("не называет разделов сверх этих двенадцати", () => {
    const headings = [...doc.matchAll(/^## .+$/gm)].map((match) => match[0]);
    expect(headings).toEqual(SECTIONS);
  });
});

const endpointsSrc = readFileSync(join(ROOT, "src/lib/emsp/oicp/endpoints.ts"), "utf8");

/** Пути модулей берутся из самого `endpoints.ts`: сверка идёт с кодом, не с памятью. */
function pathsFromCode(): Record<string, string> {
  const start = endpointsSrc.indexOf("const PATHS = {");
  const block = endpointsSrc.slice(start, endpointsSrc.indexOf("} as const;", start));
  const out: Record<string, string> = {};
  for (const match of block.matchAll(/(\w+):\s*\n?\s*"([^"]+)"/g)) out[match[1]] = match[2];
  return out;
}

describe("адреса OICP", () => {
  it("называет каждый ключ модуля вместе с его путём", () => {
    const paths = pathsFromCode();
    expect(Object.keys(paths).sort()).toEqual([...OICP_MODULES].sort());
    for (const [key, path] of Object.entries(paths)) {
      expect(doc, `ключ ${key}`).toContain(`\`${key}\``);
      expect(doc, `путь ${key}`).toContain(path);
    }
  });

  it("не называет выдуманных адресов и выгрузок", () => {
    // Имя вида `pull…` / `authorizeRemote…` / `pushAuthentication…` в документе —
    // это либо ключ адреса, либо наша выгрузка. Третьего не бывает: выдуманное
    // имя читатель примет за существующее и пойдёт его искать.
    const syncSrc = readFileSync(join(ROOT, "src/lib/emsp/oicp/sync.ts"), "utf8");
    const ours = [...syncSrc.matchAll(/export async function (\w+)/g)].map((match) => match[1]);
    const allowed = new Set<string>([...OICP_MODULES, ...ours]);

    const named = new Set(
      [...doc.matchAll(/`((?:pull|authorizeRemote|pushAuthentication)[A-Za-z]*)`/g)].map(
        (match) => match[1],
      ),
    );
    const invented = [...named].filter((name) => !allowed.has(name));
    expect(invented).toEqual([]);
    for (const key of OICP_MODULES) expect(named.has(key), `адрес ${key}`).toBe(true);
  });

  it("называет все десять модулей перечня ТЗ", () => {
    for (const module of [
      "Versions",
      "Credentials",
      "Hub Client Info",
      "Locations",
      "Tariffs",
      "Tokens",
      "Commands",
      "Sessions",
      "CDRs",
      "Charging Profiles",
    ]) {
      expect(doc, module).toContain(module);
    }
  });
});

/** Функции, которыми документ разрешает проверять входящий пример. */
const PARSERS: Record<string, (value: never) => unknown> = {
  evseDataRecordsOf: (value) => evseDataRecordsOf(value),
  evseStatusRecordsOf: (value) => evseStatusRecordsOf(value),
  pricingProductDataOf: (value) => pricingProductDataOf(value),
  evsePricingOf: (value) => evsePricingOf(value),
  readAcknowledgement: (value) => readAcknowledgement(value),
  readChargingNotification: (value) => readChargingNotification(value),
  toMeasuredCdr: (value) => toMeasuredCdr(value, { hubId: "hubject" }),
  toCatalogue: (value) => toCatalogue([value], { hubId: "hubject" }),
  toTariffs: (value) => toTariffs(value, { hubId: "hubject" }),
  statusOf: (value) => statusOf(value),
};

/** Исходящие тела: документ обязан показывать ровно то, что строит код. */
const BUILDERS: Record<string, () => unknown> = {
  buildRemoteStart: () =>
    buildRemoteStart({
      providerId: "SK-PWT",
      evseId: "SK*ABC*E100",
      sessionId: "f9a1c0de-0000-4000-8000-000000000001",
      evcoId: evcoIdFor("demo-driver", "SK-PWT"),
      productId: "AC",
    }),
  buildRemoteStop: () =>
    buildRemoteStop({
      providerId: "SK-PWT",
      evseId: "SK*ABC*E100",
      sessionId: "f9a1c0de-0000-4000-8000-000000000001",
    }),
  buildPushAuthenticationData: () =>
    buildPushAuthenticationData({
      providerId: "SK-PWT",
      actionType: "insert",
      tokens: [
        { kind: "app", userId: "demo-driver" },
        { kind: "rfid", uid: "04:A1:B2:C3:D4:E5:F6" },
      ],
    }),
};

type Example = { parser: string; verb: "Разбирается" | "Строит"; json: string };

function examplesOf(text: string): Example[] {
  const out: Example[] = [];
  const re = /\*(Разбирается|Строит) `(\w+)`\.\*\s*\n+```json\n([\s\S]*?)\n```/g;
  for (const match of text.matchAll(re)) {
    out.push({ verb: match[1] as Example["verb"], parser: match[2], json: match[3] });
  }
  return out;
}

describe("примеры JSON", () => {
  it("каждый блок json привязан к функции", () => {
    const blocks = [...doc.matchAll(/```json\n/g)].length;
    expect(examplesOf(doc)).toHaveLength(blocks);
  });

  it("входящие примеры разбираются настоящей функцией адаптера", () => {
    const incoming = examplesOf(doc).filter((example) => example.verb === "Разбирается");
    expect(incoming.length).toBeGreaterThanOrEqual(8);
    for (const example of incoming) {
      const parser = PARSERS[example.parser];
      expect(parser, `нет такой функции: ${example.parser}`).toBeTypeOf("function");
      const value = JSON.parse(example.json) as never;
      expect(() => parser(value), `пример ${example.parser}`).not.toThrow();
    }
  });

  it("исходящие примеры равны тому, что строит код", () => {
    const outgoing = examplesOf(doc).filter((example) => example.verb === "Строит");
    expect(outgoing.map((example) => example.parser).sort()).toEqual(
      Object.keys(BUILDERS).sort(),
    );
    for (const example of outgoing) {
      expect(JSON.parse(example.json), example.parser).toEqual(BUILDERS[example.parser]());
    }
  });
});
