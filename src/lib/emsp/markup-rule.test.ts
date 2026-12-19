import { describe, expect, it } from "vitest";
import { pickMarkupRule, type MarkupRuleRow } from "./markup-rule";

const rule = (over: Partial<MarkupRuleRow> = {}): MarkupRuleRow => ({
  id: "base",
  name: "Базовая ставка",
  countryCode: null,
  zoneCode: null,
  operatorKey: null,
  stationKind: null,
  cpoPriceFrom: null,
  cpoPriceTo: null,
  percent: 18,
  perKwh: 0,
  perSession: 0,
  priority: 0,
  activeFrom: new Date("2026-12-19T00:00:00.000Z"),
  ...over,
});

const context = {
  countryCode: "SK",
  zoneCode: null,
  operatorKey: "SK*ABC",
  stationKind: "DC",
  cpoPricePerKwh: 0.39,
};

describe("pickMarkupRule", () => {
  it("базовое правило подходит всегда", () => {
    expect(pickMarkupRule([rule()], context)?.percent).toBe(18);
  });

  it("пустая таблица — правила нет", () => {
    expect(pickMarkupRule([], context)).toBeNull();
  });

  it("несовпадение страны выбрасывает правило целиком", () => {
    expect(pickMarkupRule([rule({ countryCode: "CZ" })], context)).toBeNull();
  });

  it("несовпадение сети выбрасывает правило", () => {
    expect(pickMarkupRule([rule({ operatorKey: "DE*XYZ" })], context)).toBeNull();
  });

  it("несовпадение рода станции выбрасывает правило", () => {
    expect(pickMarkupRule([rule({ stationKind: "AC_3_PHASE" })], context)).toBeNull();
  });

  it("точное правило бьёт общее", () => {
    const picked = pickMarkupRule(
      [rule(), rule({ id: "sk", countryCode: "SK", percent: 15 })],
      context,
    );
    expect(picked?.id).toBe("sk");
  });

  it("два условия точнее одного", () => {
    const picked = pickMarkupRule(
      [
        rule({ id: "sk", countryCode: "SK", percent: 15 }),
        rule({ id: "sk-dc", countryCode: "SK", stationKind: "DC", percent: 12 }),
      ],
      context,
    );
    expect(picked?.id).toBe("sk-dc");
  });

  it("при равной точности выигрывает приоритет", () => {
    const picked = pickMarkupRule(
      [
        rule({ id: "a", countryCode: "SK", percent: 15, priority: 1 }),
        rule({ id: "b", countryCode: "SK", percent: 10, priority: 5 }),
      ],
      context,
    );
    expect(picked?.id).toBe("b");
  });

  it("при равном приоритете выигрывает позднейшее", () => {
    const picked = pickMarkupRule(
      [
        rule({ id: "old", countryCode: "SK", activeFrom: new Date("2026-12-01T00:00:00.000Z") }),
        rule({ id: "new", countryCode: "SK", activeFrom: new Date("2026-12-18T00:00:00.000Z") }),
      ],
      context,
    );
    expect(picked?.id).toBe("new");
  });

  it("вилка цены включает нижнюю границу", () => {
    const picked = pickMarkupRule(
      [rule({ id: "cheap", cpoPriceFrom: 0.39, cpoPriceTo: 0.5, percent: 20 })],
      context,
    );
    expect(picked?.id).toBe("cheap");
  });

  it("вилка цены исключает верхнюю границу", () => {
    expect(
      pickMarkupRule([rule({ id: "cheap", cpoPriceFrom: 0.1, cpoPriceTo: 0.39 })], context),
    ).toBeNull();
  });

  it("неизвестная цена CPO делает условие вилки невыполненным", () => {
    const blind = { ...context, cpoPricePerKwh: null };
    expect(pickMarkupRule([rule({ cpoPriceFrom: 0.1 })], blind)).toBeNull();
    // Базовое правило без вилки при этом работает: цена ему не нужна.
    expect(pickMarkupRule([rule()], blind)?.percent).toBe(18);
  });

  it("зона сужает так же, как страна", () => {
    const inZone = { ...context, zoneCode: "SK-WEST" };
    expect(pickMarkupRule([rule({ zoneCode: "SK-WEST", percent: 9 })], inZone)?.percent).toBe(9);
    expect(pickMarkupRule([rule({ zoneCode: "SK-EAST" })], inZone)).toBeNull();
  });

  it("правило по зоне не применяется там, где зона неизвестна", () => {
    expect(pickMarkupRule([rule({ zoneCode: "SK-WEST" })], context)).toBeNull();
  });
});
