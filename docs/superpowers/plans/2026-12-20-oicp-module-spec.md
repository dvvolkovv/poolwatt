# Спецификация модулей OICP 2.3: документ и сторож — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Сдать результат 3 этапа 1 единого ТЗ — документ «Спецификация модулей
OICP 2.3», где по каждому модулю перечня ТЗ названы роль, адреса, push/pull,
частота синхронизации, обработка ошибок и примеры JSON, причём примеры
исполняемые: сторож пропускает каждый через настоящую функцию адаптера.

**Architecture:** Документ — один файл `docs/integration/oicp-module-spec.md`
по-русски, двенадцать разделов второго уровня. Сторож —
`src/lib/ops/oicp-module-spec-doc.test.ts`: разбирает документ как текст,
сверяет адреса с `PATHS`, коды отказа с `CODES`, состояния со `STATUSES`, виды
уведомлений с `EVENTS`, частоты с `worker/index.ts`, и прогоняет каждый
```json-блок через функцию, названную в строке перед ним. Правок рабочего кода
и миграций нет.

**Tech Stack:** Markdown, vitest, `node:fs`, адаптер `src/lib/emsp/oicp/**`,
`worker/index.ts`.

Спецификация: `docs/superpowers/specs/2026-12-20-oicp-module-spec-design.md`.

---

## Файлы

- Создать: `docs/integration/oicp-module-spec.md` — сам документ.
- Создать: `src/lib/ops/oicp-module-spec-doc.test.ts` — сторож расхождения.
- Изменить: `docs/integration/api-catalogue.md` — ссылка на документ рядом со
  ссылками на OpenAPI и архитектуру.
- Изменить: `docs/integration/emsp-gateway-architecture.md` — в разделе
  «Адреса OICP 2.3» ссылка на подробную спецификацию.
- Читать (не менять): `src/lib/emsp/oicp/endpoints.ts`,
  `src/lib/emsp/oicp/commands.ts`, `src/lib/emsp/oicp/evse-data.ts`,
  `src/lib/emsp/oicp/notifications.ts`, `src/lib/emsp/oicp/envelope.ts`,
  `src/lib/emsp/oicp/cdr.ts`, `src/lib/emsp/oicp/tokens.ts`,
  `src/lib/emsp/oicp/pricing.ts`, `worker/index.ts`.

Соглашения разбора, на которых держится сторож (документ обязан их соблюдать):

- Заголовки второго уровня — ровно двенадцать, точными словами из Task 1.
- Перед каждым блоком ```json стоит отдельная строка вида
  `*Разбирается `имяФункции`.*` (для входящих тел) или
  `*Строит `имяФункции`.*` (для исходящих). Имя — в обратных кавычках.
- Таблица частот — в разделе «Общие правила обмена», строки вида
  `| \`ключМодуля\` | частота | в расписании \| не в расписании |`.
- Таблицы кодов, состояний и видов уведомлений — первая ячейка строки в
  обратных кавычках: код (`"018"`), состояние (`Available`), вид (`Progress`).

---

## Task 1: Сторож — каркас и разделы

**Files:**
- Create: `src/lib/ops/oicp-module-spec-doc.test.ts`
- Test: он сам

- [ ] **Step 1: Написать падающий тест на двенадцать разделов**

```ts
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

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
    for (const heading of SECTIONS) expect(doc).toContain(heading);
  });

  it("не называет разделов сверх этих двенадцати", () => {
    const headings = [...doc.matchAll(/^## .+$/gm)].map((m) => m[0]);
    expect(headings).toEqual(SECTIONS);
  });
});
```

- [ ] **Step 2: Прогнать и убедиться, что падает**

Run: `cd ~/poolwatt && ./node_modules/.bin/vitest run src/lib/ops/oicp-module-spec-doc.test.ts`
Expected: FAIL — «существует» ждёт true, получает false.

- [ ] **Step 3: Создать заготовку документа с двенадцатью заголовками**

Создать `docs/integration/oicp-module-spec.md` с первой строкой
`# Спецификация модулей OICP 2.3` и двенадцатью заголовками из `SECTIONS`,
без тела разделов.

- [ ] **Step 4: Прогнать — зелено**

Run: `cd ~/poolwatt && ./node_modules/.bin/vitest run src/lib/ops/oicp-module-spec-doc.test.ts`
Expected: PASS, 3 случая.

- [ ] **Step 5: Коммит**

```bash
git add docs/integration/oicp-module-spec.md src/lib/ops/oicp-module-spec-doc.test.ts
git commit -m "docs(emsp): каркас спецификации модулей OICP и сторож разделов"
```

---

## Task 2: Адреса и модули перечня ТЗ

**Files:**
- Modify: `src/lib/ops/oicp-module-spec-doc.test.ts`
- Modify: `docs/integration/oicp-module-spec.md`

- [ ] **Step 1: Написать падающие тесты**

```ts
import { OICP_MODULES } from "@/lib/emsp/oicp/endpoints";

const endpoints = readFileSync(join(ROOT, "src/lib/emsp/oicp/endpoints.ts"), "utf8");

/** Пути модулей — из самого `endpoints.ts`, чтобы сверка шла с кодом. */
function pathsFromCode(): Record<string, string> {
  const block = endpoints.slice(endpoints.indexOf("const PATHS = {"));
  const out: Record<string, string> = {};
  for (const m of block.matchAll(/(\w+):\s*\n?\s*"([^"]+)"/g)) out[m[1]] = m[2];
  return out;
}

describe("адреса OICP", () => {
  it("называет каждый ключ модуля вместе с его путём", () => {
    const paths = pathsFromCode();
    expect(Object.keys(paths).sort()).toEqual([...OICP_MODULES].sort());
    for (const [key, path] of Object.entries(paths)) {
      expect(doc, `ключ ${key}`).toContain("`" + key + "`");
      expect(doc, `путь ${key}`).toContain(path);
    }
  });

  it("не называет ключей сверх семи", () => {
    const named = new Set(
      [...doc.matchAll(/`(pull[A-Za-z]+|authorizeRemote[A-Za-z]+|pushAuthenticationData)`/g)]
        .map((m) => m[1]),
    );
    expect([...named].sort()).toEqual([...OICP_MODULES].sort());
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
```

- [ ] **Step 2: Прогнать — падает**

Expected: FAIL — в заготовке путей нет.

- [ ] **Step 3: Написать разделы «Versions, Credentials», «Hub Client Info»,
      «Locations», «Tariffs», «Tokens», «Commands» с адресами и путями**

Каждый адрес — строкой вида:
`` `pullEvseData` → `/api/oicp/evsepull/v23/providers/{providerId}/data-records` ``

- [ ] **Step 4: Прогнать — зелено**

- [ ] **Step 5: Коммит**

```bash
git commit -am "docs(emsp): адреса семи модулей OICP и сверка с endpoints.ts"
```

---

## Task 3: Исполняемые примеры входящих тел

**Files:**
- Modify: `src/lib/ops/oicp-module-spec-doc.test.ts`
- Modify: `docs/integration/oicp-module-spec.md`

- [ ] **Step 1: Написать падающий тест**

```ts
import {
  evseDataRecordsOf,
  evsePricingOf,
  evseStatusRecordsOf,
  pricingProductDataOf,
} from "@/lib/emsp/oicp/envelope";
import { readAcknowledgement } from "@/lib/emsp/oicp/commands";
import { readChargingNotification } from "@/lib/emsp/oicp/notifications";
import { toMeasuredCdr } from "@/lib/emsp/oicp/cdr";
import { statusOf, toCatalogue } from "@/lib/emsp/oicp/evse-data";
import { toTariffs } from "@/lib/emsp/oicp/pricing";

/** Что умеет проверить пример. Имя — то, что стоит в документе. */
const PARSERS: Record<string, (value: never) => unknown> = {
  evseDataRecordsOf: (v) => evseDataRecordsOf(v),
  evseStatusRecordsOf: (v) => evseStatusRecordsOf(v),
  pricingProductDataOf: (v) => pricingProductDataOf(v),
  evsePricingOf: (v) => evsePricingOf(v),
  readAcknowledgement: (v) => readAcknowledgement(v),
  readChargingNotification: (v) => readChargingNotification(v),
  toMeasuredCdr: (v) => toMeasuredCdr(v, { hubId: "hubject" }),
  toCatalogue: (v) => toCatalogue([v], { hubId: "hubject" }),
  toTariffs: (v) => toTariffs(v, { hubId: "hubject" }),
  statusOf: (v) => statusOf(v),
};

type Example = { parser: string; verb: "Разбирается" | "Строит"; json: string };

function examplesOf(text: string): Example[] {
  const out: Example[] = [];
  const re = /\*(Разбирается|Строит) `(\w+)`\.\*\s*\n+```json\n([\s\S]*?)\n```/g;
  for (const m of text.matchAll(re)) out.push({ verb: m[1] as Example["verb"], parser: m[2], json: m[3] });
  return out;
}

describe("примеры JSON", () => {
  it("каждый блок json привязан к функции", () => {
    const blocks = [...doc.matchAll(/```json\n/g)].length;
    expect(examplesOf(doc)).toHaveLength(blocks);
  });

  it("входящие примеры разбираются настоящей функцией адаптера", () => {
    const incoming = examplesOf(doc).filter((e) => e.verb === "Разбирается");
    expect(incoming.length).toBeGreaterThanOrEqual(8);
    for (const example of incoming) {
      const parser = PARSERS[example.parser];
      expect(parser, `нет такой функции: ${example.parser}`).toBeTypeOf("function");
      const value = JSON.parse(example.json);
      expect(() => parser(value as never), `пример ${example.parser}`).not.toThrow();
    }
  });
});
```

- [ ] **Step 2: Прогнать — падает** (примеров в документе ещё нет).

- [ ] **Step 3: Вписать в документ восемь входящих примеров**

По одному на `evseDataRecordsOf`, `toCatalogue`, `evseStatusRecordsOf`,
`pricingProductDataOf`, `evsePricingOf`, `readAcknowledgement`,
`readChargingNotification`, `toMeasuredCdr`. Данные — из фикстур тестов
адаптера (`SK*ABC*E100`, `Nabíjačky s.r.o.`, `SK*ABC:AC`), чтобы пример был
тем же, на чём код проверен.

- [ ] **Step 4: Прогнать — зелено**

- [ ] **Step 5: Коммит**

```bash
git commit -am "docs(emsp): исполняемые примеры входящих тел OICP"
```

---

## Task 4: Исходящие тела совпадают с построенными

**Files:**
- Modify: `src/lib/ops/oicp-module-spec-doc.test.ts`
- Modify: `docs/integration/oicp-module-spec.md`

- [ ] **Step 1: Написать падающий тест**

```ts
import { buildPushAuthenticationData, buildRemoteStart, buildRemoteStop } from "@/lib/emsp/oicp/commands";
// (buildPushAuthenticationData — из "@/lib/emsp/oicp/tokens")

const BUILDERS: Record<string, () => unknown> = {
  buildRemoteStart: () =>
    buildRemoteStart({
      providerId: "SK-PWT",
      evseId: "SK*ABC*E100",
      sessionId: "f9a1c0de-0000-4000-8000-000000000001",
      evcoId: "SKPWT7KJ4M2QX",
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
      tokens: [{ kind: "rfid", uid: "04A1B2C3D4E5F6" }],
    }),
};

it("исходящие примеры равны тому, что строит код", () => {
  const outgoing = examplesOf(doc).filter((e) => e.verb === "Строит");
  expect(outgoing.map((e) => e.parser).sort()).toEqual(Object.keys(BUILDERS).sort());
  for (const example of outgoing) {
    expect(JSON.parse(example.json), example.parser).toEqual(BUILDERS[example.parser]());
  }
});
```

- [ ] **Step 2: Прогнать — падает.**

- [ ] **Step 3: Вписать три исходящих примера, взяв значения из вывода кода**

Получить настоящий вывод:

```bash
cd ~/poolwatt && ./node_modules/.bin/tsx -e '
import { buildRemoteStart, buildRemoteStop } from "./src/lib/emsp/oicp/commands";
import { buildPushAuthenticationData, evcoIdFor } from "./src/lib/emsp/oicp/tokens";
console.log(JSON.stringify(buildRemoteStart({providerId:"SK-PWT",evseId:"SK*ABC*E100",sessionId:"f9a1c0de-0000-4000-8000-000000000001",evcoId:evcoIdFor("demo","SK-PWT"),productId:"AC"}), null, 2));
'
```

- [ ] **Step 4: Прогнать — зелено**

- [ ] **Step 5: Коммит**

```bash
git commit -am "docs(emsp): исходящие тела OICP сверяются с построенными"
```

---

## Task 5: Коды отказа, состояния точки, виды уведомлений — в обе стороны

**Files:**
- Modify: `src/lib/ops/oicp-module-spec-doc.test.ts`
- Modify: `docs/integration/oicp-module-spec.md`

- [ ] **Step 1: Написать падающий тест**

```ts
const commandsSrc = readFileSync(join(ROOT, "src/lib/emsp/oicp/commands.ts"), "utf8");
const evseSrc = readFileSync(join(ROOT, "src/lib/emsp/oicp/evse-data.ts"), "utf8");
const notifySrc = readFileSync(join(ROOT, "src/lib/emsp/oicp/notifications.ts"), "utf8");

function keysOfTable(src: string, marker: string): string[] {
  const start = src.indexOf(marker);
  const block = src.slice(start, src.indexOf("};", start));
  return [...block.matchAll(/^\s*"?([A-Za-z0-9]+)"?:/gm)].map((m) => m[1]);
}

function firstCells(text: string): string[] {
  return [...text.matchAll(/^\|\s*`([^`]+)`\s*\|/gm)].map((m) => m[1]);
}

it("коды отказа совпадают с CODES", () => {
  const code = keysOfTable(commandsSrc, "const CODES:");
  const named = firstCells(doc).filter((cell) => /^\d{3}$/.test(cell));
  expect(named.sort()).toEqual(code.sort());
});

it("состояния точки совпадают со STATUSES", () => {
  const code = keysOfTable(evseSrc, "const STATUSES:");
  const named = firstCells(doc).filter((cell) =>
    ["available", "occupied", "reserved", "outofservice", "unknown", "evsenotfound"].includes(cell.toLowerCase()),
  );
  expect(named.map((c) => c.toLowerCase()).sort()).toEqual([...code, "EvseNotFound"].map((c) => c.toLowerCase()).sort());
});

it("виды уведомлений совпадают с EVENTS", () => {
  const code = keysOfTable(notifySrc, "const EVENTS:");
  const named = firstCells(doc).filter((cell) => ["Start", "Progress", "End", "Error"].includes(cell));
  expect(named.sort()).toEqual(code.sort());
});
```

- [ ] **Step 2: Прогнать — падает.**

- [ ] **Step 3: Вписать три таблицы.** Коды — пятнадцать строк из `CODES`;
      состояния — пять из `STATUSES` плюс `EvseNotFound` отдельной строкой;
      виды — четыре из `EVENTS` с событием машины состояний в соседней ячейке.

- [ ] **Step 4: Прогнать — зелено**

- [ ] **Step 5: Коммит**

```bash
git commit -am "docs(emsp): коды отказа, состояния точки и виды уведомлений под сторожем"
```

---

## Task 6: Частоты синхронизации и честность про расписание

**Files:**
- Modify: `src/lib/ops/oicp-module-spec-doc.test.ts`
- Modify: `docs/integration/oicp-module-spec.md`

- [ ] **Step 1: Написать падающий тест**

```ts
const worker = readFileSync(join(ROOT, "worker/index.ts"), "utf8");

type Freq = { module: string; period: string; scheduled: boolean };

function frequencies(text: string): Freq[] {
  const section = text.slice(text.indexOf("## Общие правила обмена"));
  const out: Freq[] = [];
  for (const m of section.matchAll(/^\|\s*`(\w+)`\s*\|([^|]+)\|\s*(в расписании|не в расписании)\s*\|/gm)) {
    out.push({ module: m[1], period: m[2].trim(), scheduled: m[3] === "в расписании" });
  }
  return out;
}

it("у каждого адреса названа частота", () => {
  const rows = frequencies(doc);
  expect(rows.map((r) => r.module).sort()).toEqual([...OICP_MODULES].sort());
  for (const row of rows) expect(row.period, row.module).not.toBe("");
});

it("«в расписании» означает вызов в воркере", () => {
  for (const row of frequencies(doc)) {
    const calls = ["pullCatalogue", "pullStatuses", "pullPricing"].some((fn) => worker.includes(fn));
    if (row.scheduled) expect(calls, `${row.module} объявлен в расписании`).toBe(true);
  }
});
```

- [ ] **Step 2: Прогнать — падает.**

- [ ] **Step 3: Вписать таблицу частот.** Сегодня все семь строк —
      «не в расписании», с причиной в разделе «Чего ещё нет».

- [ ] **Step 4: Прогнать — зелено**

- [ ] **Step 5: Коммит**

```bash
git commit -am "docs(emsp): таблица частот синхронизации сверяется с расписанием воркера"
```

---

## Task 7: Пути, «чего ещё нет», общие правила

**Files:**
- Modify: `src/lib/ops/oicp-module-spec-doc.test.ts`
- Modify: `docs/integration/oicp-module-spec.md`

- [ ] **Step 1: Написать падающий тест**

```ts
it("не называет несуществующих путей", () => {
  const paths = [...doc.matchAll(/`([a-z][\w./-]*\/[\w./-]+\.(?:ts|tsx|json|md|prisma|js))`/g)].map((m) => m[1]);
  expect(paths.length).toBeGreaterThan(5);
  const missing = [...new Set(paths)].filter((path) => !existsSync(join(ROOT, path)));
  expect(missing).toEqual([]);
});

it("у каждой строки «чего нет» названа причина", () => {
  const section = doc.slice(doc.indexOf("## Чего ещё нет"));
  const items = [...section.matchAll(/^- \*\*(.+?)\*\*(.*)$/gm)];
  expect(items.length).toBeGreaterThanOrEqual(4);
  for (const item of items) {
    expect(item[2], item[1]).toMatch(/потому что|пока|ждёт|до /);
  }
});

it("называет журнал, идемпотентность и гейт", () => {
  const section = doc.slice(doc.indexOf("## Общие правила обмена"));
  for (const word of ["HubMessage", "HUB_ROAMING", "SessionID", "cdrId"]) {
    expect(section, word).toContain(word);
  }
});
```

- [ ] **Step 2: Прогнать — падает.**

- [ ] **Step 3: Дописать разделы «Sessions», «CDRs», «Charging Profiles и
      команды шага 1.4», «Общие правила обмена», «Чего ещё нет».**

- [ ] **Step 4: Прогнать — зелено**

- [ ] **Step 5: Коммит**

```bash
git commit -am "docs(emsp): общие правила обмена и чего у спецификации OICP ещё нет"
```

---

## Task 8: Испытать сторож мутацией

**Files:** никаких правок — проверка.

- [ ] **Step 1: Испортить поле в примере** (`EvseID` → `EvseId` в примере
      `evseDataRecordsOf`), прогнать, убедиться, что падает, вернуть.

- [ ] **Step 2: Добавить в таблицу кодов строку `` `999` ``**, прогнать,
      убедиться, что падает, вернуть.

- [ ] **Step 3: Переставить строку таблицы частот на «в расписании»**,
      прогнать, убедиться, что падает, вернуть.

- [ ] **Step 4: Записать исход мутаций в отчёт.**

---

## Task 9: Ссылки и сдача

**Files:**
- Modify: `docs/integration/api-catalogue.md`
- Modify: `docs/integration/emsp-gateway-architecture.md`

- [ ] **Step 1: Дописать ссылку в перечень API** рядом со ссылками на OpenAPI
      и архитектуру шлюза.

- [ ] **Step 2: Дописать ссылку в раздел «Адреса OICP 2.3» архитектуры.**

- [ ] **Step 3: Прогнать оба сторожа и типизацию**

```bash
cd ~/poolwatt && ./node_modules/.bin/vitest run src/lib/ops/ && ./node_modules/.bin/tsc --noEmit
```

- [ ] **Step 4: Коммит и обновление реестра**

```bash
git commit -am "docs(emsp): ссылки на спецификацию модулей OICP"
```
