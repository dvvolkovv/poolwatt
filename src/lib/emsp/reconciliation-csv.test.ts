// Выгрузка расхождений сверки — чистая часть: что в строке и как экранировано.

import { describe, expect, it } from "vitest";

import {
  RECONCILIATION_CSV_HEADER,
  parseTheirList,
  reconciliationCsvFilename,
  renderReconciliationCsv,
  TheirListError,
  type ReconciliationItemView,
  type ReconciliationPeriodView,
} from "./reconciliation-view";

const PERIOD: ReconciliationPeriodView = {
  id: "rec-1",
  hubId: "hubject",
  kind: "DAILY_CDR",
  periodStart: new Date("2026-12-18T00:00:00.000Z"),
  periodEnd: new Date("2026-12-19T00:00:00.000Z"),
  status: "MISMATCHED",
  currency: "EUR",
  ourCount: 2,
  ourTotal: 31.4,
  theirCount: 2,
  theirTotal: 30,
  diffCount: 1,
  diffTotal: 1.4,
  marginTotal: 5.6,
  note: null,
  closedAt: null,
  createdAt: new Date("2026-12-19T03:15:00.000Z"),
  updatedAt: new Date("2026-12-19T03:15:00.000Z"),
};

const DIFFERENT: ReconciliationItemView = {
  id: "item-1",
  cdrId: "CDR-1",
  kind: "AMOUNT_DIFF",
  ourTotal: 17.2,
  theirTotal: 15.8,
  diff: 1.4,
  note: null,
  sessionId: "sess-1",
  sessionStatus: "COMPLETED",
  driver: "anna",
  evseId: "SK*PWT*E1",
  operatorName: "ZSE Drive",
  endedAt: new Date("2026-12-18T19:20:00.000Z"),
  capturedAmount: 22.8,
  extraAmount: null,
  shortfall: null,
};

const MISSING_OURS: ReconciliationItemView = {
  id: "item-2",
  cdrId: "CDR-UNKNOWN",
  kind: "MISSING_OURS",
  ourTotal: null,
  theirTotal: 9.5,
  diff: 9.5,
  note: null,
  sessionId: null,
  sessionStatus: null,
  driver: null,
  evseId: null,
  operatorName: null,
  endedAt: null,
  capturedAmount: null,
  extraAmount: null,
  shortfall: null,
};

function rows(csv: string): string[][] {
  return csv
    .trimEnd()
    .split("\n")
    .map((line) => line.split(";").map((cell) => cell.replace(/^"|"$/g, "")));
}

describe("выгрузка расхождений", () => {
  it("первая строка — шапка", () => {
    const csv = renderReconciliationCsv(PERIOD, [DIFFERENT]);
    expect(rows(csv)[0]).toEqual([...RECONCILIATION_CSV_HEADER]);
  });

  it("границы периода стоят в каждой строке: выгрузку фильтруют, а не читают шапку", () => {
    const csv = renderReconciliationCsv(PERIOD, [DIFFERENT, MISSING_OURS]);
    const body = rows(csv).slice(1);
    expect(body).toHaveLength(2);
    for (const row of body) {
      expect(row[0]).toBe("DAILY_CDR");
      expect(row[1]).toBe("2026-12-18");
      expect(row[2]).toBe("2026-12-19");
    }
  });

  it("у строки без нашей записи так и написано «записи нет», а не пустая ячейка", () => {
    const csv = renderReconciliationCsv(PERIOD, [MISSING_OURS]);
    const row = rows(csv)[1];
    expect(row).toContain("MISSING_OURS");
    // Наш итог — пустая ячейка, а не ноль: ноль означал бы бесплатную зарядку.
    const ourTotal = row[rows(csv)[0].indexOf("our_total")];
    expect(ourTotal).toBe("");
    expect(row[rows(csv)[0].indexOf("their_total")]).toBe("9.50");
  });

  it("расхождение — по модулю: интересна величина спора, а не знак", () => {
    const csv = renderReconciliationCsv(PERIOD, [
      { ...DIFFERENT, ourTotal: 15.8, theirTotal: 17.2, diff: 1.4 },
    ]);
    expect(rows(csv)[1][rows(csv)[0].indexOf("diff")]).toBe("1.40");
  });

  it("опасная ячейка экранируется общим правилом", () => {
    const csv = renderReconciliationCsv(PERIOD, [
      { ...DIFFERENT, operatorName: "=HYPERLINK(\"evil\")" },
    ]);
    expect(csv).toContain("'=HYPERLINK");
  });

  it("период без расхождений — только шапка, а не пустой файл", () => {
    const csv = renderReconciliationCsv({ ...PERIOD, status: "MATCHED", diffCount: 0 }, []);
    expect(rows(csv)).toHaveLength(1);
  });

  it("имя файла называет вид сверки и последний день периода", () => {
    // Период полуоткрыт; в имени стоит последний день внутри него, как у
    // бухгалтерской выгрузки, — иначе файл за 18-е называется 19-м.
    expect(reconciliationCsvFilename(PERIOD)).toBe(
      "poolwatt-roaming-daily-cdr-2026-12-18.csv",
    );
  });

  it("месячная сверка названа своим видом", () => {
    expect(reconciliationCsvFilename({ ...PERIOD, kind: "MONTHLY_INVOICE" })).toContain(
      "monthly-invoice",
    );
  });
});

describe("перечень чужой стороны", () => {
  it("номер и сумма через «;»", () => {
    expect(parseTheirList("CDR-1;15.80\nCDR-2;9,50")).toEqual([
      { cdrId: "CDR-1", total: "15.80" },
      { cdrId: "CDR-2", total: "9.50" },
    ]);
  });

  it("шапка портала пропускается, а не ломает разбор", () => {
    expect(parseTheirList("cdr_id;total\nCDR-1;15.80")).toEqual([
      { cdrId: "CDR-1", total: "15.80" },
    ]);
  });

  it("пустые строки и примечания не считаются записями", () => {
    expect(parseTheirList("# выгрузка портала\n\nCDR-1;1.00\n\n")).toHaveLength(1);
  });

  it("строка без суммы — отказ, а не запись с нулём", () => {
    expect(() => parseTheirList("CDR-1")).toThrow(TheirListError);
  });

  it("не-сумма — отказ с номером строки", () => {
    expect(() => parseTheirList("CDR-1;1.00\nCDR-2;пятнадцать")).toThrow(/Строка 2/);
  });

  it("один номер дважды — отказ: молча сложить значило бы подогнать итог", () => {
    expect(() => parseTheirList("CDR-1;1.00\nCDR-1;2.00")).toThrow(/дважды/);
  });

  it("пустой перечень — отказ: сверять не с чем", () => {
    expect(() => parseTheirList("   \n\n")).toThrow(TheirListError);
  });
});
