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
    for (const name of [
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
      expect(doc, name).toContain(name);
    }
  });
});

/**
 * Функции, которыми документ разрешает проверять входящий пример, и — главное
 * — что из разбора должно получиться.
 *
 * «Не бросило исключения» для примера слишком слабо, и это выяснилось
 * мутацией: переименованное поле `EvseID` → `EvseId` в примере выгрузки
 * станций разбор проходит, потому что конверт цел, а записи внутри никто не
 * смотрит. Читатель же возьмёт из документа именно поле — и получит пустой
 * каталог. Поэтому у каждого примера названо, чего от него ждут.
 */
const PARSERS: Record<string, (value: never) => void> = {
  evseDataRecordsOf: (value) => {
    const records = evseDataRecordsOf(value);
    expect(records.length).toBeGreaterThan(0);
    for (const record of records) {
      expect(record.EvseID, "запись без EvseID").toBeTruthy();
      expect(record.OperatorID, "запись без OperatorID").toBeTruthy();
    }
  },
  evseStatusRecordsOf: (value) => {
    const records = evseStatusRecordsOf(value);
    expect(records.length).toBeGreaterThan(0);
    for (const record of records) {
      expect(record.EvseID, "состояние без EvseID").toBeTruthy();
      expect(record.EvseStatus, "состояние без EvseStatus").toBeTruthy();
    }
  },
  pricingProductDataOf: (value) => {
    const data = pricingProductDataOf(value);
    expect(data.length).toBeGreaterThan(0);
    for (const item of data) {
      expect(item.OperatorID, "продукты без оператора").toBeTruthy();
      expect(item.PricingProductDataRecords?.length ?? 0).toBeGreaterThan(0);
    }
  },
  evsePricingOf: (value) => {
    const links = evsePricingOf(value);
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      expect(link.EvseID, "привязка без EvseID").toBeTruthy();
      expect(link.EvseIDProductList?.length ?? 0).toBeGreaterThan(0);
    }
  },
  readAcknowledgement: (value) => {
    const ack = readAcknowledgement(value);
    // Пример в документе — удачный ответ с кодом «000».
    expect(ack.accepted, "пример удачного ответа не читается как принятый").toBe(true);
    expect(ack.sessionId, "ответ без номера сеанса").toBeTruthy();
  },
  readChargingNotification: (value) => {
    const notification = readChargingNotification(value);
    expect(notification.sessionId).toBeTruthy();
    expect(notification.evseId).toBeTruthy();
    expect(notification.energyKwh, "из примера не вышло объёма").not.toBeNull();
    expect(notification.durationSec, "из примера не вышло длительности").not.toBeNull();
  },
  toMeasuredCdr: (value) => {
    const measured = toMeasuredCdr(value, { hubId: "hubject" });
    expect(measured.totalEnergyKwh).toBeGreaterThan(0);
    expect(measured.totalTimeSec).toBeGreaterThan(0);
    expect(measured.productId, "итог без продукта: тариф выбирать нечем").toBeTruthy();
    expect(measured.meterMismatch, "пример с расхождением показаний").toBe(false);
  },
  toCatalogue: (value) => {
    const catalogue = toCatalogue([value], { hubId: "hubject" });
    expect(catalogue.skipped, "запись из примера пропущена").toEqual([]);
    expect(catalogue.groups.length).toBe(1);
    const location = catalogue.groups[0].locations[0];
    expect(location, "из примера не вышло станции").toBeTruthy();
    expect(location.evses.length).toBeGreaterThan(0);
    expect(location.evses[0].connectors.length).toBeGreaterThan(0);
  },
  toTariffs: (value) => {
    const parsed = toTariffs(value, { hubId: "hubject" });
    expect(parsed.rejected, "продукт из примера отклонён").toEqual([]);
    expect(parsed.tariffs.length).toBeGreaterThan(0);
    const elements = parsed.tariffs[0].elements;
    expect(Array.isArray(elements), "элементы тарифа не список").toBe(true);
    expect((elements as unknown[]).length).toBeGreaterThan(0);
  },
  statusOf: (value) => {
    const update = statusOf(value);
    expect(update.evseId).toBeTruthy();
    expect(update.note, "состояние из примера нам незнакомо").toBeUndefined();
  },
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
      // Зовём напрямую, а не через `not.toThrow()`: так в отчёте видно, какое
      // именно ожидание примера не сошлось, а не только «что-то бросило».
      parser(JSON.parse(example.json) as never);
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

const commandsSrc = readFileSync(join(ROOT, "src/lib/emsp/oicp/commands.ts"), "utf8");
const evseSrc = readFileSync(join(ROOT, "src/lib/emsp/oicp/evse-data.ts"), "utf8");
const notifySrc = readFileSync(join(ROOT, "src/lib/emsp/oicp/notifications.ts"), "utf8");
const workerSrc = readFileSync(join(ROOT, "worker/index.ts"), "utf8");

/** Ключи таблицы из исходника: сверка идёт с кодом, а не со списком в тесте. */
function keysOfTable(src: string, marker: string): string[] {
  const start = src.indexOf(marker);
  expect(start, `в коде нет таблицы ${marker}`).toBeGreaterThan(-1);
  const block = src.slice(start, src.indexOf("};", start));
  return [...block.matchAll(/^\s*"?([A-Za-z0-9]+)"?:\s/gm)].map((match) => match[1]);
}

/** Первые ячейки строк таблиц документа, обрамлённые обратными кавычками. */
function firstCells(text: string): string[] {
  return [...text.matchAll(/^\|\s*`([^`]+)`\s*\|/gm)].map((match) => match[1]);
}

describe("таблицы документа сверяются с кодом", () => {
  it("коды отказа совпадают с CODES", () => {
    const inCode = keysOfTable(commandsSrc, "const CODES:");
    expect(inCode.length).toBeGreaterThanOrEqual(15);
    const named = firstCells(doc).filter((cell) => /^\d{3}$/.test(cell));
    expect(named.sort()).toEqual([...inCode].sort());
  });

  it("состояния точки совпадают со STATUSES плюс EvseNotFound", () => {
    const inCode = keysOfTable(evseSrc, "const STATUSES:");
    const expected = [...inCode, "evsenotfound"].sort();
    const named = firstCells(doc)
      .map((cell) => cell.toLowerCase())
      .filter((cell) => expected.includes(cell))
      .sort();
    expect(named).toEqual(expected);
  });

  it("виды уведомлений совпадают с EVENTS", () => {
    const inCode = keysOfTable(notifySrc, "const EVENTS:");
    expect(inCode).toHaveLength(4);
    const named = firstCells(doc).filter((cell) => inCode.includes(cell));
    expect(named.sort()).toEqual([...inCode].sort());
  });
});

type Frequency = { module: string; period: string; scheduled: boolean };

function frequencies(text: string): Frequency[] {
  const section = text.slice(text.indexOf("## Общие правила обмена"));
  const out: Frequency[] = [];
  const re = /^\|\s*`(\w+)`\s*\|([^|]+)\|\s*(в расписании|не в расписании)\s*\|/gm;
  for (const match of section.matchAll(re)) {
    out.push({
      module: match[1],
      period: match[2].trim(),
      scheduled: match[3] === "в расписании",
    });
  }
  return out;
}

describe("частота синхронизации", () => {
  it("названа у каждого из семи адресов", () => {
    const rows = frequencies(doc);
    expect(rows.map((row) => row.module).sort()).toEqual([...OICP_MODULES].sort());
    for (const row of rows) expect(row.period, row.module).not.toBe("");
  });

  it("«в расписании» означает вызов выгрузки в воркере", () => {
    const syncSrc = readFileSync(join(ROOT, "src/lib/emsp/oicp/sync.ts"), "utf8");
    const pulls = [...syncSrc.matchAll(/export async function (\w+)/g)].map((match) => match[1]);
    const calledInWorker = pulls.some((name) => workerSrc.includes(name));
    for (const row of frequencies(doc)) {
      if (row.scheduled) {
        expect(calledInWorker, `${row.module} объявлен в расписании`).toBe(true);
      }
    }
  });
});

describe("документ не расходится с деревом", () => {
  it("не называет несуществующих путей", () => {
    const paths = [
      ...doc.matchAll(/`([a-z][\w./-]*\/[\w./-]+\.(?:ts|tsx|json|md|prisma|js))`/g),
    ].map((match) => match[1]);
    expect(paths.length).toBeGreaterThan(5);
    const missing = [...new Set(paths)].filter((path) => !existsSync(join(ROOT, path)));
    expect(missing).toEqual([]);
  });

  it("у каждой строки «чего нет» названа причина", () => {
    const section = doc.slice(doc.indexOf("## Чего ещё нет"));
    const items = [...section.matchAll(/^- \*\*(.+?)\*\*(.*)$/gm)];
    expect(items.length).toBeGreaterThanOrEqual(4);
    for (const item of items) {
      expect(item[2], item[1]).toMatch(/потому что|пока|ждёт|нет адреса|до /);
    }
  });

  it("называет журнал, идемпотентность и гейт", () => {
    const section = doc.slice(doc.indexOf("## Общие правила обмена"));
    for (const word of ["HubMessage", "HUB_ROAMING", "SessionID", "cdrId"]) {
      expect(section, word).toContain(word);
    }
  });
});
