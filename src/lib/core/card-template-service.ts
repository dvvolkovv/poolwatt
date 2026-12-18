// Шаблон карточки объекта в базе: чтение, засев и правка из админки.
//
// Правило слоя: всё, что здесь пишется, — только поля карточки. Мощность,
// ёмкость, зона и статус объекта остаются колонками `Asset`, потому что их
// читают биржа, оракул и диспетчер; шаблон описывает то, что сверх них.

import type { AssetKind, Prisma, PrismaClient } from "@prisma/client";

import { prisma } from "@/lib/prisma";

import {
  cardValues,
  defaultFieldsFor,
  isCardKey,
  validateCardValues,
  type CardField,
  type CardFieldErrorCode,
  type CardValue,
} from "./card-fields";

type Db = PrismaClient | Prisma.TransactionClient;

export class CardTemplateError extends Error {}

function toField(row: {
  key: string;
  label: string;
  valueType: CardField["valueType"];
  unit: string | null;
  options: string[];
  required: boolean;
  position: number;
}): CardField {
  return {
    key: row.key,
    label: row.label,
    valueType: row.valueType,
    unit: row.unit,
    options: row.options,
    required: row.required,
    position: row.position,
  };
}

/** Поля карточки этого типа источника, в порядке показа. */
export async function readCardFields(
  kind: AssetKind,
  db: Db = prisma,
): Promise<CardField[]> {
  const rows = await db.cardTemplate.findMany({
    where: { kind },
    orderBy: [{ position: "asc" }, { key: "asc" }],
  });
  return rows.map(toField);
}

/**
 * Засев полей по умолчанию. Повторный запуск ничего не портит: уже заведённое
 * поле не трогается — админка главнее кода.
 */
export async function seedCardTemplates(
  db: Db = prisma,
): Promise<{ created: number }> {
  const kinds: AssetKind[] = [
    "SOLAR",
    "WIND",
    "BIOGAS",
    "GEOTHERMAL",
    "HYDRO",
    "STORAGE",
    "HOUSEHOLD",
    "MIXED",
  ];
  let created = 0;
  for (const kind of kinds) {
    for (const field of defaultFieldsFor(kind)) {
      const result = await db.cardTemplate.createMany({
        data: {
          kind,
          key: field.key,
          label: field.label,
          valueType: field.valueType,
          unit: field.unit ?? null,
          options: [...(field.options ?? [])],
          required: Boolean(field.required),
          position: field.position ?? 0,
        },
        skipDuplicates: true,
      });
      created += result.count;
    }
  }
  return { created };
}

/** Строки шаблона с их id — для админки, которой нужно убрать поле. */
export async function readCardTemplateRows(kind: AssetKind, db: Db = prisma) {
  return db.cardTemplate.findMany({
    where: { kind },
    orderBy: [{ position: "asc" }, { key: "asc" }],
    select: {
      id: true,
      key: true,
      label: true,
      valueType: true,
      unit: true,
      options: true,
      required: true,
      position: true,
    },
  });
}

export type NewCardField = {
  key: string;
  label: string;
  valueType: CardField["valueType"];
  unit?: string | null;
  options?: string[];
  required?: boolean;
  position?: number;
};

/** Новое поле карточки — то самое «новый тип источника заводится в админке». */
export async function addCardField(
  kind: AssetKind,
  field: NewCardField,
  db: Db = prisma,
): Promise<{ id: string }> {
  const key = field.key.trim();
  if (!isCardKey(key)) {
    throw new CardTemplateError(
      "Ключ поля — латиница, цифры и подчёркивание, начиная с буквы",
    );
  }
  const label = field.label.trim();
  if (label === "") throw new CardTemplateError("У поля должна быть подпись");

  const options = (field.options ?? []).map((o) => o.trim()).filter(Boolean);
  if (field.valueType === "SELECT" && options.length < 2) {
    throw new CardTemplateError("У поля выбора должно быть хотя бы два варианта");
  }

  const existing = await db.cardTemplate.findUnique({
    where: { kind_key: { kind, key } },
    select: { id: true },
  });
  if (existing) throw new CardTemplateError("Такое поле у этого типа уже есть");

  const last = await db.cardTemplate.findFirst({
    where: { kind },
    orderBy: { position: "desc" },
    select: { position: true },
  });

  const row = await db.cardTemplate.create({
    data: {
      kind,
      key,
      label,
      valueType: field.valueType,
      unit: field.unit?.trim() || null,
      options: field.valueType === "SELECT" ? options : [],
      required: Boolean(field.required),
      position: field.position ?? (last ? last.position + 1 : 0),
    },
    select: { id: true },
  });
  return row;
}

/**
 * Убрать поле из шаблона. Значения, которые объекты уже записали, остаются в
 * `Asset.attributes` нетронутыми: поле могут вернуть, а стирать чужие данные
 * по нажатию в админке нельзя. Читаются они всё равно только по шаблону.
 */
export async function removeCardField(id: string, db: Db = prisma): Promise<void> {
  await db.cardTemplate.delete({ where: { id } }).catch(() => {
    throw new CardTemplateError("Такого поля нет");
  });
}

/** Карточка объекта, как её показывает страница: поля шаблона и значения. */
export async function readAssetCard(
  assetId: string,
  db: Db = prisma,
): Promise<{ fields: CardField[]; values: Record<string, CardValue> }> {
  const asset = await db.asset.findUnique({
    where: { id: assetId },
    select: { kind: true, attributes: true },
  });
  if (!asset) throw new CardTemplateError("Нет такого объекта");
  const fields = await readCardFields(asset.kind, db);
  return { fields, values: cardValues(fields, asset.attributes) };
}

/**
 * Записать карточку. Либо принимается целиком, либо не принимается вовсе:
 * половина карточки в базе хуже, чем форма с подчёркнутым полем.
 */
export async function saveAssetCard(
  assetId: string,
  input: Record<string, string | undefined>,
  db: Db = prisma,
): Promise<
  | { ok: true; values: Record<string, CardValue> }
  | { ok: false; errors: Record<string, CardFieldErrorCode> }
> {
  const asset = await db.asset.findUnique({
    where: { id: assetId },
    select: { kind: true },
  });
  if (!asset) throw new CardTemplateError("Нет такого объекта");

  const fields = await readCardFields(asset.kind, db);
  const { values, errors } = validateCardValues(fields, input);
  if (Object.keys(errors).length > 0) return { ok: false, errors };

  await db.asset.update({
    where: { id: assetId },
    data: { attributes: values as Prisma.InputJsonValue },
  });
  return { ok: true, values };
}
