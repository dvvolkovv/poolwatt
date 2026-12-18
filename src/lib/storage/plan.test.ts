import { describe, expect, it } from "vitest";

import { buildStoragePlan, type StorageRule } from "./plan";

const RULE: StorageRule = {
  chargeBelowPrice: 0.1,
  dischargeAbovePrice: 0.2,
  minSocPct: 20,
  maxSocPct: 90,
};

const at = (hour: number) => new Date(Date.UTC(2026, 11, 18, hour, 0, 0));

/** Ночь дешёвая, день дорогой — ровно тот случай, ради которого правило есть. */
const DAY = [
  { at: at(0), price: 0.05 },
  { at: at(1), price: 0.06 },
  { at: at(2), price: 0.05 },
  { at: at(10), price: 0.25 },
  { at: at(11), price: 0.3 },
  { at: at(12), price: 0.15 },
];

describe("buildStoragePlan", () => {
  it("ночью запасает, днём отдаёт, в середине держит", () => {
    // Ёмкость с запасом: иначе потолок заряда упирается на первом же часе, и
    // «держит» вместо «запасает» — это правильное поведение, но не тот случай,
    // который здесь проверяется.
    const plan = buildStoragePlan({
      capacityKwh: 20,
      storedKwh: 5,
      powerKw: 5,
      intervalMinutes: 60,
      rule: RULE,
      prices: DAY,
    });

    expect(plan.steps.map((s) => s.action)).toEqual([
      "charge",
      "charge",
      "charge",
      "discharge",
      "discharge",
      "hold",
    ]);
  });

  it("не запасает выше потолка заряда", () => {
    const plan = buildStoragePlan({
      capacityKwh: 10,
      storedKwh: 8.5,
      powerKw: 5,
      intervalMinutes: 60,
      rule: RULE,
      prices: [{ at: at(0), price: 0.05 }],
    });
    // Потолок 90% от 10 кВт·ч — доливается только половина киловатт-часа.
    expect(plan.steps[0].kwh).toBeCloseTo(0.5, 3);
    expect(plan.steps[0].socKwh).toBeCloseTo(9, 3);
  });

  it("не отдаёт ниже резерва", () => {
    const plan = buildStoragePlan({
      capacityKwh: 10,
      storedKwh: 2.4,
      powerKw: 5,
      intervalMinutes: 60,
      rule: RULE,
      prices: [{ at: at(11), price: 0.3 }],
    });
    // Резерв 20% — отдать можно только 0,4 кВт·ч.
    expect(plan.steps[0].kwh).toBeCloseTo(0.4, 3);
    expect(plan.steps[0].socKwh).toBeCloseTo(2, 3);
  });

  it("мощность объекта ограничивает шаг", () => {
    const plan = buildStoragePlan({
      capacityKwh: 100,
      storedKwh: 50,
      powerKw: 3,
      intervalMinutes: 60,
      rule: RULE,
      prices: [{ at: at(0), price: 0.05 }],
    });
    expect(plan.steps[0].kwh).toBeCloseTo(3, 3);
  });

  it("получасовой интервал отдаёт половину часовой мощности", () => {
    const plan = buildStoragePlan({
      capacityKwh: 100,
      storedKwh: 50,
      powerKw: 4,
      intervalMinutes: 30,
      rule: RULE,
      prices: [{ at: at(0), price: 0.05 }],
    });
    expect(plan.steps[0].kwh).toBeCloseTo(2, 3);
  });

  it("без порогов план ничего не делает — это не ошибка, а выключенное правило", () => {
    const plan = buildStoragePlan({
      capacityKwh: 10,
      storedKwh: 5,
      powerKw: 5,
      intervalMinutes: 60,
      rule: { chargeBelowPrice: null, dischargeAbovePrice: null, minSocPct: 0, maxSocPct: 100 },
      prices: DAY,
    });
    expect(plan.steps.every((s) => s.action === "hold")).toBe(true);
    expect(plan.chargeKwh).toBe(0);
    expect(plan.dischargeKwh).toBe(0);
    expect(plan.expectedProfit).toBe(0);
  });

  it("ожидаемая выгода — разница между тем, что отдано, и тем, что запасено", () => {
    const plan = buildStoragePlan({
      capacityKwh: 10,
      storedKwh: 5,
      powerKw: 10,
      intervalMinutes: 60,
      rule: RULE,
      prices: [
        { at: at(0), price: 0.05 }, // долив до потолка: 4 кВт·ч × 0,05 = 0,20
        { at: at(10), price: 0.25 }, // отдача до резерва: 7 кВт·ч × 0,25 = 1,75
      ],
    });
    expect(plan.chargeKwh).toBeCloseTo(4, 3);
    expect(plan.dischargeKwh).toBeCloseTo(7, 3);
    expect(plan.expectedProfit).toBeCloseTo(1.55, 2);
  });

  it("цена ровно на пороге отдачи считается дорогой, а на пороге заряда — нет", () => {
    const plan = buildStoragePlan({
      capacityKwh: 10,
      storedKwh: 5,
      powerKw: 5,
      intervalMinutes: 60,
      rule: RULE,
      prices: [
        { at: at(10), price: 0.2 },
        { at: at(11), price: 0.1 },
      ],
    });
    expect(plan.steps[0].action).toBe("discharge");
    expect(plan.steps[1].action).toBe("hold");
  });

  it("пустой ряд цен — пустой план, а не выдуманный", () => {
    const plan = buildStoragePlan({
      capacityKwh: 10,
      storedKwh: 5,
      powerKw: 5,
      intervalMinutes: 60,
      rule: RULE,
      prices: [],
    });
    expect(plan.steps).toEqual([]);
    expect(plan.expectedProfit).toBe(0);
  });
});
