// Поля карточки объекта: правила без базы.
//
// Этап 0 единого ТЗ: поля карточки задаются шаблоном по типу объекта, а новый
// тип источника заводится в админке, а не правкой кода. Здесь — сам разбор
// значений и набор полей по умолчанию, которым засевается таблица
// `CardTemplate`. Ни одна строка отсюда не влияет на биржу, оракул и
// диспетчер: для них правда по-прежнему в колонках `Asset`.

import type { AssetKind, CardFieldType } from "@prisma/client";

export type CardField = {
  key: string;
  label: string;
  valueType: CardFieldType;
  unit?: string | null;
  options?: readonly string[];
  required?: boolean;
  position?: number;
};

export type CardValue = string | number | boolean;

/** Почему значение не приняли. Строку подбирает интерфейс. */
export type CardFieldErrorCode =
  | "required"
  | "notANumber"
  | "notAnInteger"
  | "notInOptions"
  | "tooLong";

export const CARD_TEXT_LIMIT = 500;

/** Ключ поля: только латиница, цифры и подчёркивание, с буквы. */
export function isCardKey(key: string): boolean {
  return /^[a-z][a-z0-9_]{0,39}$/i.test(key);
}

function parseNumber(raw: string): number | null {
  const normalized = raw.trim().replace(",", ".");
  if (normalized === "") return null;
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

const TRUE_WORDS = new Set(["true", "on", "1", "yes", "да"]);
const FALSE_WORDS = new Set(["false", "off", "0", "no", "нет", ""]);

/**
 * Разбирает то, что пришло из формы, по шаблону карточки.
 *
 * Пустое необязательное поле не превращается в пустую строку: его в карточке
 * просто нет. Ключ, которого в шаблоне не объявлено, отбрасывается молча —
 * иначе форму можно было бы дописать чем угодно.
 */
export function validateCardValues(
  fields: readonly CardField[],
  input: Record<string, string | undefined>,
): {
  values: Record<string, CardValue>;
  errors: Record<string, CardFieldErrorCode>;
} {
  const values: Record<string, CardValue> = {};
  const errors: Record<string, CardFieldErrorCode> = {};

  for (const field of fields) {
    const raw = (input[field.key] ?? "").trim();

    if (field.valueType === "BOOLEAN") {
      const lowered = raw.toLowerCase();
      if (TRUE_WORDS.has(lowered)) values[field.key] = true;
      else if (FALSE_WORDS.has(lowered)) {
        if (field.required && raw === "") errors[field.key] = "required";
        else values[field.key] = false;
      } else errors[field.key] = "notInOptions";
      continue;
    }

    if (raw === "") {
      if (field.required) errors[field.key] = "required";
      continue;
    }

    switch (field.valueType) {
      case "NUMBER":
      case "INTEGER": {
        const value = parseNumber(raw);
        if (value === null) {
          errors[field.key] = "notANumber";
          break;
        }
        if (field.valueType === "INTEGER" && !Number.isInteger(value)) {
          errors[field.key] = "notAnInteger";
          break;
        }
        values[field.key] = value;
        break;
      }
      case "SELECT": {
        if (!(field.options ?? []).includes(raw)) {
          errors[field.key] = "notInOptions";
          break;
        }
        values[field.key] = raw;
        break;
      }
      default: {
        if (raw.length > CARD_TEXT_LIMIT) {
          errors[field.key] = "tooLong";
          break;
        }
        values[field.key] = raw;
      }
    }
  }

  return { values, errors };
}

/** Значения карточки, как их читает страница: только объявленные поля. */
export function cardValues(
  fields: readonly CardField[],
  stored: unknown,
): Record<string, CardValue> {
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return {};
  const source = stored as Record<string, unknown>;
  const out: Record<string, CardValue> = {};
  for (const field of fields) {
    const value = source[field.key];
    if (
      typeof value === "string" ||
      typeof value === "number" ||
      typeof value === "boolean"
    ) {
      out[field.key] = value;
    }
  }
  return out;
}

const f = (
  key: string,
  label: string,
  valueType: CardFieldType,
  extra: Partial<CardField> = {},
): CardField => ({ key, label, valueType, ...extra });

/**
 * Поля по умолчанию для каждого типа источника — то, чем описывают объект в
 * самой отрасли. Это засев таблицы, а не правда в коде: заведённое в админке
 * поле живёт дальше своей жизнью, и отсюда его никто не перезапишет.
 */
export const DEFAULT_CARD_FIELDS: Record<AssetKind, CardField[]> = {
  SOLAR: [
    f("panelArea", "Площадь панелей", "NUMBER", { unit: "м²" }),
    f("panelOrientation", "Ориентация панелей", "SELECT", {
      options: ["юг", "юго-восток", "юго-запад", "восток", "запад", "север"],
    }),
    f("panelTiltDeg", "Угол наклона", "INTEGER", { unit: "°" }),
    f("inverters", "Инверторы", "TEXT"),
  ],
  WIND: [
    f("turbineCount", "Число турбин", "INTEGER", { required: true }),
    f("turbinePowerKw", "Мощность турбины", "NUMBER", { unit: "кВт" }),
    f("hubHeightM", "Высота башни", "NUMBER", { unit: "м" }),
    f("capacityFactorPct", "Коэффициент использования", "NUMBER", { unit: "%" }),
  ],
  BIOGAS: [
    f("feedstock", "Сырьё", "TEXT", { required: true }),
    f("heatOutputKw", "Тепловая мощность", "NUMBER", { unit: "кВт" }),
    f("schedulable", "График выработки управляем", "BOOLEAN"),
  ],
  GEOTHERMAL: [
    f("heatOutputKw", "Тепловая мощность", "NUMBER", { unit: "кВт" }),
    f("baseLoad", "Работает в базовой нагрузке", "BOOLEAN"),
    f("wellDepthM", "Глубина скважины", "NUMBER", { unit: "м" }),
  ],
  HYDRO: [
    f("hydroType", "Тип", "SELECT", {
      required: true,
      options: ["русловая", "гарантированная", "ГАЭС"],
    }),
    f("seasonality", "Сезонность", "TEXT"),
    f("canStore", "Может накапливать", "BOOLEAN"),
  ],
  STORAGE: [
    f("chargePowerKw", "Мощность заряда", "NUMBER", { unit: "кВт" }),
    f("dischargePowerKw", "Мощность разряда", "NUMBER", { unit: "кВт" }),
    f("cycleCount", "Циклов пройдено", "INTEGER"),
    f("serialNumber", "Серийный номер", "TEXT"),
  ],
  HOUSEHOLD: [
    f("roofAreaM2", "Площадь крыши", "NUMBER", { unit: "м²" }),
    f("annualUseKwh", "Потребление за год", "NUMBER", { unit: "кВт·ч" }),
    f("hasPanels", "Панели уже стоят", "BOOLEAN"),
    f("hasStorage", "Домашнее хранилище стоит", "BOOLEAN"),
  ],
  MIXED: [f("composition", "Состав объекта", "TEXT")],
};

/** Поля по умолчанию с проставленным порядком — как их кладут в таблицу. */
export function defaultFieldsFor(kind: AssetKind): CardField[] {
  return DEFAULT_CARD_FIELDS[kind].map((field, index) => ({
    ...field,
    position: index,
  }));
}
