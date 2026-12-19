import { describe, expect, it } from "vitest";
import { activeFilterCount, parseDriverFilters, toQuery } from "./driver-filters";

const q = (s: string) => parseDriverFilters(new URLSearchParams(s));

describe("parseDriverFilters", () => {
  it("пустой адрес — пустой набор", () => {
    expect(q("")).toEqual({
      standards: [],
      powerMin: null,
      powerMax: null,
      availableOnly: false,
      operators: [],
      payPlwt: false,
    });
  });

  it("разъёмы списком через запятую, неизвестные отброшены", () => {
    expect(q("connector=IEC_62196_T2,CHADEMO,ПРИДУМАННЫЙ").standards).toEqual([
      "IEC_62196_T2",
      "CHADEMO",
    ]);
  });

  it("повторённый разъём не удваивается", () => {
    expect(q("connector=CHADEMO,CHADEMO").standards).toEqual(["CHADEMO"]);
  });

  it("мощность от и до", () => {
    const f = q("powerMin=50&powerMax=150");
    expect([f.powerMin, f.powerMax]).toEqual([50, 150]);
  });

  it("перевёрнутая вилка мощности меняется местами, а не отбрасывается", () => {
    const f = q("powerMin=150&powerMax=50");
    expect([f.powerMin, f.powerMax]).toEqual([50, 150]);
  });

  it("мусор в мощности отброшен", () => {
    expect(q("powerMin=много").powerMin).toBeNull();
  });

  it("отрицательная мощность отброшена", () => {
    expect(q("powerMin=-50").powerMin).toBeNull();
  });

  it("только свободные и оплата в PLWT", () => {
    const f = q("free=1&plwt=1");
    expect([f.availableOnly, f.payPlwt]).toEqual([true, true]);
  });

  it("сети CPO списком", () => {
    expect(q("operator=SK*ABC,DE*XYZ").operators).toEqual(["SK*ABC", "DE*XYZ"]);
  });
});

describe("toQuery", () => {
  it("набор уезжает в адрес и возвращается тем же", () => {
    const f = q("connector=CHADEMO&powerMin=50&free=1&operator=SK*ABC&plwt=1");
    expect(parseDriverFilters(new URLSearchParams(toQuery(f)))).toEqual(f);
  });

  it("пустой набор не оставляет в адресе ничего", () => {
    expect(toQuery(q(""))).toBe("");
  });
});

describe("activeFilterCount", () => {
  it("считает включённые условия, а вилку мощности — одним", () => {
    expect(activeFilterCount(q("connector=CHADEMO&powerMin=50&powerMax=150&free=1"))).toBe(3);
  });

  it("у пустого набора условий нет", () => {
    expect(activeFilterCount(q(""))).toBe(0);
  });
});
