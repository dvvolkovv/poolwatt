import { describe, expect, it } from "vitest";

import {
  CARD_TEXT_LIMIT,
  DEFAULT_CARD_FIELDS,
  cardValues,
  defaultFieldsFor,
  isCardKey,
  validateCardValues,
  type CardField,
} from "./card-fields";

const FIELDS: CardField[] = [
  { key: "turbineCount", label: "Число турбин", valueType: "INTEGER", required: true },
  { key: "hubHeightM", label: "Высота", valueType: "NUMBER" },
  { key: "note", label: "Заметка", valueType: "TEXT" },
  { key: "schedulable", label: "Управляем", valueType: "BOOLEAN" },
  {
    key: "hydroType",
    label: "Тип",
    valueType: "SELECT",
    options: ["русловая", "ГАЭС"],
  },
];

describe("isCardKey", () => {
  it("принимает латиницу, цифры и подчёркивание с буквы", () => {
    expect(isCardKey("turbineCount")).toBe(true);
    expect(isCardKey("panel_area_2")).toBe(true);
  });

  it("не принимает кириллицу, пробел, точку и начало с цифры", () => {
    expect(isCardKey("число")).toBe(false);
    expect(isCardKey("panel area")).toBe(false);
    expect(isCardKey("panel.area")).toBe(false);
    expect(isCardKey("2panels")).toBe(false);
    expect(isCardKey("")).toBe(false);
  });
});

describe("validateCardValues", () => {
  it("целое принимается, дробь в целом поле — нет", () => {
    // Галочка, которую не поставили, — это «нет», а не отсутствие ответа:
    // форма булева поля не присылает ничего, когда она снята.
    expect(validateCardValues(FIELDS, { turbineCount: "3" }).values).toEqual({
      turbineCount: 3,
      schedulable: false,
    });
    expect(validateCardValues(FIELDS, { turbineCount: "3.5" }).errors).toEqual({
      turbineCount: "notAnInteger",
    });
  });

  it("запятая в числе читается как дробная часть", () => {
    const { values } = validateCardValues(FIELDS, {
      turbineCount: "2",
      hubHeightM: "98,5",
    });
    expect(values.hubHeightM).toBe(98.5);
  });

  it("не число — отказ, а не ноль", () => {
    const { values, errors } = validateCardValues(FIELDS, {
      turbineCount: "2",
      hubHeightM: "высокая",
    });
    expect(errors).toEqual({ hubHeightM: "notANumber" });
    expect(values.hubHeightM).toBeUndefined();
  });

  it("обязательное пустое поле — отказ", () => {
    expect(validateCardValues(FIELDS, {}).errors).toEqual({
      turbineCount: "required",
    });
  });

  it("необязательное пустое поле просто не попадает в карточку", () => {
    const { values } = validateCardValues(FIELDS, {
      turbineCount: "1",
      note: "   ",
    });
    expect(values).toEqual({ turbineCount: 1, schedulable: false });
    expect("note" in values).toBe(false);
  });

  it("выбор — только из объявленных вариантов", () => {
    expect(
      validateCardValues(FIELDS, { turbineCount: "1", hydroType: "ГАЭС" }).values
        .hydroType,
    ).toBe("ГАЭС");
    expect(
      validateCardValues(FIELDS, { turbineCount: "1", hydroType: "морская" })
        .errors,
    ).toEqual({ hydroType: "notInOptions" });
  });

  it("да и нет читаются и словом, и галочкой формы", () => {
    expect(
      validateCardValues(FIELDS, { turbineCount: "1", schedulable: "on" }).values
        .schedulable,
    ).toBe(true);
    expect(
      validateCardValues(FIELDS, { turbineCount: "1", schedulable: "нет" })
        .values.schedulable,
    ).toBe(false);
    expect(
      validateCardValues(FIELDS, { turbineCount: "1", schedulable: "может быть" })
        .errors,
    ).toEqual({ schedulable: "notInOptions" });
  });

  it("слишком длинный текст — отказ, а не обрезка", () => {
    const { errors } = validateCardValues(FIELDS, {
      turbineCount: "1",
      note: "д".repeat(CARD_TEXT_LIMIT + 1),
    });
    expect(errors).toEqual({ note: "tooLong" });
  });

  it("ключ, которого нет в шаблоне, отбрасывается молча", () => {
    const { values, errors } = validateCardValues(FIELDS, {
      turbineCount: "1",
      somethingElse: "что угодно",
    });
    expect(values.somethingElse).toBeUndefined();
    expect(errors.somethingElse).toBeUndefined();
  });
});

describe("cardValues", () => {
  it("читает только объявленные поля и только простые значения", () => {
    const stored = {
      turbineCount: 3,
      note: "рядом с дорогой",
      somethingElse: "мимо шаблона",
      broken: { nested: true },
    };
    expect(cardValues(FIELDS, stored)).toEqual({
      turbineCount: 3,
      note: "рядом с дорогой",
    });
  });

  it("мусор вместо карточки — пустая карточка, а не падение", () => {
    expect(cardValues(FIELDS, null)).toEqual({});
    expect(cardValues(FIELDS, "строка")).toEqual({});
    expect(cardValues(FIELDS, [1, 2])).toEqual({});
  });
});

describe("поля по умолчанию", () => {
  it("у каждого типа источника они есть, и ключи годные", () => {
    for (const [kind, fields] of Object.entries(DEFAULT_CARD_FIELDS)) {
      expect(fields.length, kind).toBeGreaterThan(0);
      for (const field of fields) {
        expect(isCardKey(field.key), `${kind}/${field.key}`).toBe(true);
        expect(field.label.length, `${kind}/${field.key}`).toBeGreaterThan(0);
        if (field.valueType === "SELECT") {
          expect(field.options?.length, `${kind}/${field.key}`).toBeGreaterThan(1);
        }
      }
      const keys = fields.map((field) => field.key);
      expect(new Set(keys).size, kind).toBe(keys.length);
    }
  });

  it("геотермия и домохозяйство описаны — ради них перечень и расширяли", () => {
    expect(DEFAULT_CARD_FIELDS.GEOTHERMAL.length).toBeGreaterThan(0);
    expect(DEFAULT_CARD_FIELDS.HOUSEHOLD.length).toBeGreaterThan(0);
  });

  it("порядок проставляется по месту в списке", () => {
    expect(defaultFieldsFor("WIND").map((field) => field.position)).toEqual([
      0, 1, 2, 3,
    ]);
  });
});
