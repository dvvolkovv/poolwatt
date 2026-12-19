import { describe, expect, it } from "vitest";
import { buildReceiptView, ReceiptBreakdownMissingError } from "./receipt-view";

const breakdown = {
  currency: "EUR",
  cpoTotal: 9.15,
  vatAmount: 1.52,
  lines: [
    {
      type: "ENERGY",
      quantity: 21.5,
      unitPrice: 0.39,
      amount: 8.39,
      vat: 20,
      tariffElementIndex: 0,
    },
    {
      type: "TIME",
      quantity: 1.0333,
      unitPrice: 0.74,
      amount: 0.76,
      vat: 20,
      tariffElementIndex: 0,
    },
  ],
};

const cdr = {
  cdrId: "CDR-1",
  currency: "EUR",
  totalEnergyKwh: 21.5,
  totalTimeSec: 3720,
  totalParkingSec: 0,
  cpoTotal: 9.15,
  vatAmount: 1.52,
  breakdown,
  startedAt: new Date("2026-12-19T09:00:00.000Z"),
  endedAt: new Date("2026-12-19T10:02:00.000Z"),
};

const session = {
  currency: "EUR",
  holdAmount: 15,
  quote: { markupTotal: 0.5, total: 9.65, eurTotal: 9.65 },
};

const operator = { name: "CPO Example", countryCode: "SK" };
const args = { cdr, session, operator, timeZone: "Europe/Bratislava" };

describe("buildReceiptView", () => {
  it("строки расчёта и итог CPO берутся из разбивки CDR", () => {
    const v = buildReceiptView(args);
    expect(v.lines).toHaveLength(2);
    expect(v.cpoTotal).toBe(9.15);
  });

  it("наценка Poolwatt — отдельная строка, а не растворена в цене CPO", () => {
    const v = buildReceiptView(args);
    expect(v.markupTotal).toBe(0.5);
    expect(v.total).toBe(9.65);
  });

  it("поставщик энергии — оператор станции, Poolwatt — посредник", () => {
    const v = buildReceiptView(args);
    expect(v.energySupplier).toBe("CPO Example");
    expect(v.intermediary).toBe(true);
  });

  it("ставка НДС — только та, что передал CPO", () => {
    const bare = { ...cdr, vatAmount: null, breakdown: { ...breakdown, vatAmount: null } };
    expect(buildReceiptView({ ...args, cdr: bare }).vatAmount).toBeNull();
  });

  it("страна НДС — страна станции, а не наша", () => {
    expect(buildReceiptView(args).vatCountry).toBe("SK");
  });

  it("списано и возвращено пусты, пока нет эквайринга", () => {
    const v = buildReceiptView(args);
    expect(v.captured).toBeNull();
    expect(v.released).toBeNull();
  });

  it("EUR-эквивалент только настоящий", () => {
    const czk = { ...cdr, currency: "CZK", breakdown: { ...breakdown, currency: "CZK" } };
    const v = buildReceiptView({
      ...args,
      cdr: czk,
      session: {
        currency: "CZK",
        holdAmount: 400,
        quote: { markupTotal: 0.5, total: 9.65, eurTotal: null },
      },
      timeZone: "Europe/Prague",
    });
    expect(v.eurTotal).toBeNull();
    expect(v.eurUnavailableReason).toBe("FX_RATE_UNKNOWN");
  });

  it("без разбивки движка чек не собирается: разбирать спор нечем", () => {
    expect(() => buildReceiptView({ ...args, cdr: { ...cdr, breakdown: null } })).toThrowError(
      ReceiptBreakdownMissingError,
    );
  });

  it("итог больше холда виден отдельной величиной", () => {
    const v = buildReceiptView({
      ...args,
      session: { ...session, holdAmount: 5 },
    });
    expect(v.overHold).toBe(4.65);
  });

  it("итог в пределах холда долга не оставляет", () => {
    expect(buildReceiptView(args).overHold).toBe(0);
  });

  it("снимка расчёта нет — наценка не выдумывается, а объявляется неизвестной", () => {
    const v = buildReceiptView({ ...args, session: { ...session, quote: {} } });
    expect(v.markupTotal).toBeNull();
    expect(v.markupUnknown).toBe(true);
    expect(v.total).toBe(9.15);
  });

  it("время сеанса и пояс станции идут в чек как есть", () => {
    const v = buildReceiptView(args);
    expect(v.timeZone).toBe("Europe/Bratislava");
    expect(v.durationSec).toBe(3720);
    expect(v.energyKwh).toBe(21.5);
    expect(v.cdrId).toBe("CDR-1");
  });
});
