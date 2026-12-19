// Разъёмы точки: названия словами из OICP → стандарт, форма и род тока OCPI.
//
// В OICP у разъёма нет ни номера, ни мощности: есть список названий `Plugs` и
// отдельно список `ChargingFacilities`. Номер приходится давать по порядку, а
// мощность — сводить с записями о мощности.

import { describe, it, expect } from "vitest";

import { connectorsFrom } from "./plugs";

describe("connectorsFrom — названия разъёмов", () => {
  it("переводит ходовые разъёмы", () => {
    const out = connectorsFrom(
      [
        "Type 2 Outlet",
        "Type 2 Connector (Cable Attached)",
        "CCS Combo 2 Plug (Cable Attached)",
        "CHAdeMO",
        "Type F Schuko",
      ],
      [],
    );
    expect(out.unknownPlugs).toEqual([]);
    expect(out.connectors.map((c) => [c.connectorId, c.standard, c.format])).toEqual([
      ["1", "IEC_62196_T2", "SOCKET"],
      ["2", "IEC_62196_T2", "CABLE"],
      ["3", "IEC_62196_T2_COMBO", "CABLE"],
      ["4", "CHADEMO", "CABLE"],
      ["5", "DOMESTIC_F", "SOCKET"],
    ]);
  });

  it("нумерует разъёмы порядком списка", () => {
    // Своих номеров в протоколе нет; порядок приходит от CPO и повторяется от
    // выгрузки к выгрузке.
    const out = connectorsFrom(["CHAdeMO", "Type 2 Outlet"], []);
    expect(out.connectors[0]).toMatchObject({ connectorId: "1", standard: "CHADEMO" });
    expect(out.connectors[1]).toMatchObject({ connectorId: "2", standard: "IEC_62196_T2" });
  });

  it("не выбрасывает разъём, которого не знает, но и не придумывает ему стандарт", () => {
    // «Tesla Connector» в Европе и в Америке — разные вещи. Водитель стоит
    // перед настоящей розеткой, поэтому разъём остаётся; фильтр по типу его
    // честно не покажет.
    const out = connectorsFrom(["Tesla Connector", "Type 2 Outlet"], []);
    expect(out.unknownPlugs).toEqual(["Tesla Connector"]);
    expect(out.connectors).toHaveLength(2);
    expect(out.connectors[0]).toMatchObject({
      connectorId: "1",
      standard: "UNKNOWN",
      format: "UNKNOWN",
    });
  });

  it("не разбирает регистр и лишние пробелы как другой разъём", () => {
    const out = connectorsFrom(["  type 2 outlet "], []);
    expect(out.connectors[0].standard).toBe("IEC_62196_T2");
  });
});

describe("connectorsFrom — мощность", () => {
  it("раздаёт единственную запись мощности всем разъёмам", () => {
    const out = connectorsFrom(["Type 2 Outlet", "Type 2 Connector (Cable Attached)"], [
      { PowerType: "AC_3_PHASE", Power: 22, Voltage: 400, Amperage: 32 },
    ]);
    for (const connector of out.connectors) {
      expect(connector).toMatchObject({
        powerType: "AC_3_PHASE",
        maxPowerKw: 22,
        maxVoltage: 400,
        maxAmperage: 32,
      });
    }
    expect(out.maxPowerKw).toBe(22);
  });

  it("сводит разъём с записью своего рода тока", () => {
    const out = connectorsFrom(
      ["CCS Combo 2 Plug (Cable Attached)", "Type 2 Outlet"],
      [
        { PowerType: "DC", Power: 150, Voltage: 500, Amperage: 300 },
        { PowerType: "AC_3_PHASE", Power: 22, Voltage: 400, Amperage: 32 },
      ],
    );
    expect(out.connectors[0]).toMatchObject({ powerType: "DC", maxPowerKw: 150 });
    expect(out.connectors[1]).toMatchObject({ powerType: "AC_3_PHASE", maxPowerKw: 22 });
    // Мощность точки — наибольшая из её записей.
    expect(out.maxPowerKw).toBe(150);
  });

  it("при неразличимости берёт запись с наибольшей мощностью", () => {
    // Два переменных тока и разъём, по которому род тока не определить.
    const out = connectorsFrom(["Tesla Connector"], [
      { PowerType: "AC_1_PHASE", Power: 3.7 },
      { PowerType: "AC_3_PHASE", Power: 11 },
    ]);
    expect(out.connectors[0]).toMatchObject({ powerType: "AC_3_PHASE", maxPowerKw: 11 });
  });

  it("не подставляет мощность нулём, когда записей нет вовсе", () => {
    // Ноль киловатт — это обещание, что зарядка не идёт; неизвестно — это
    // неизвестно, и повремённая часть расчёта такую точку пропускает.
    const out = connectorsFrom(["Type 2 Outlet"], []);
    expect(out.connectors[0].maxPowerKw).toBeNull();
    expect(out.connectors[0].powerType).toBe("UNKNOWN");
    expect(out.maxPowerKw).toBeNull();
  });

  it("не верит отрицательной и нечисловой мощности", () => {
    const out = connectorsFrom(["Type 2 Outlet"], [
      { PowerType: "AC_3_PHASE", Power: -5, Voltage: 0, Amperage: 32 },
    ]);
    expect(out.connectors[0].maxPowerKw).toBeNull();
    expect(out.connectors[0].maxVoltage).toBeNull();
    expect(out.connectors[0].maxAmperage).toBe(32);
  });

  it("для IEC 60309 ток берёт из записи мощности, а не из имени стандарта", () => {
    // В имени OCPI стоит `_16`, но настоящий ток разъёма — 32 А.
    const out = connectorsFrom(["IEC 60309 Three Phase"], [
      { PowerType: "AC_3_PHASE", Power: 22, Voltage: 400, Amperage: 32 },
    ]);
    expect(out.connectors[0]).toMatchObject({
      standard: "IEC_60309_2_three_16",
      maxAmperage: 32,
    });
  });
});
