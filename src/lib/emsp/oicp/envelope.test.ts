// Конверт ответа хаба. Оператор в OICP лежит не в самой записи точки, а в
// обёртке `OperatorEvseData`: если его не проставить, каталог останется без
// стороны и вся выгрузка уйдёт в пропущенные.

import { describe, it, expect } from "vitest";

import {
  evseDataRecordsOf,
  evseStatusRecordsOf,
  pricingProductDataOf,
  evsePricingOf,
} from "./envelope";

describe("evseDataRecordsOf", () => {
  it("проставляет записям оператора из обёртки", () => {
    const out = evseDataRecordsOf({
      content: {
        EvseData: {
          OperatorEvseData: [
            {
              OperatorID: "SK*ABC",
              OperatorName: "Nabíjačky s.r.o.",
              EvseDataRecord: [{ EvseID: "SK*ABC*E100" }, { EvseID: "SK*ABC*E101" }],
            },
          ],
        },
      },
    });
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ EvseID: "SK*ABC*E100", OperatorID: "SK*ABC", OperatorName: "Nabíjačky s.r.o." });
    expect(out[1].OperatorID).toBe("SK*ABC");
  });

  it("оператора самой записи не затирает", () => {
    const out = evseDataRecordsOf({
      EvseData: {
        OperatorEvseData: [
          { OperatorID: "SK*ABC", EvseDataRecord: [{ EvseID: "CZ*XYZ*E1", OperatorID: "CZ*XYZ" }] },
        ],
      },
    });
    expect(out[0].OperatorID).toBe("CZ*XYZ");
  });

  it("читает и плоский список записей", () => {
    const out = evseDataRecordsOf({ EvseData: { EvseDataRecord: [{ EvseID: "SK*ABC*E100" }] } });
    expect(out).toHaveLength(1);
  });

  it("собирает нескольких операторов разом", () => {
    const out = evseDataRecordsOf({
      EvseData: {
        OperatorEvseData: [
          { OperatorID: "SK*ABC", EvseDataRecord: [{ EvseID: "SK*ABC*E1" }] },
          { OperatorID: "CZ*XYZ", EvseDataRecord: [{ EvseID: "CZ*XYZ*E1" }] },
        ],
      },
    });
    expect(out.map((record) => record.OperatorID)).toEqual(["SK*ABC", "CZ*XYZ"]);
  });

  it("на чужой форме ответа отказывается, а не отдаёт пустоту", () => {
    // Пустой список привёл бы к «у CPO кончились станции» и снёс бы каталог.
    expect(() => evseDataRecordsOf({ hello: "world" })).toThrow();
    expect(() => evseDataRecordsOf(null)).toThrow();
  });
});

describe("evseStatusRecordsOf", () => {
  it("читает статусы из обёртки оператора", () => {
    const out = evseStatusRecordsOf({
      EvseStatuses: {
        OperatorEvseStatus: [
          {
            OperatorID: "SK*ABC",
            EvseStatusRecord: [{ EvseID: "SK*ABC*E100", EvseStatus: "Available" }],
          },
        ],
      },
    });
    expect(out).toEqual([{ EvseID: "SK*ABC*E100", EvseStatus: "Available" }]);
  });

  it("читает и плоский список", () => {
    const out = evseStatusRecordsOf({
      EvseStatusRecord: [{ EvseID: "SK*ABC*E100", EvseStatus: "Occupied" }],
    });
    expect(out).toHaveLength(1);
  });
});

describe("pricingProductDataOf", () => {
  it("читает продукты оператора", () => {
    const out = pricingProductDataOf({
      content: {
        PricingProductData: [
          { OperatorID: "SK*ABC", PricingProductDataRecords: [{ ProductID: "AC" }] },
        ],
      },
    });
    expect(out).toHaveLength(1);
    expect(out[0].OperatorID).toBe("SK*ABC");
  });
});

describe("evsePricingOf", () => {
  it("читает привязку продуктов к точкам", () => {
    const out = evsePricingOf({
      content: { EvsePricing: [{ EvseID: "SK*ABC*E100", EvseIDProductList: ["AC"] }] },
    });
    expect(out).toHaveLength(1);
  });
});
