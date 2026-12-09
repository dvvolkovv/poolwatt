// Один разбор шага мастера пункта — ТЗ §29.
//
// Схема сорока полей жила внутри серверного действия страницы. Когда у
// мастера появился метод `PATCH /v1/points/{id}` (O-7), вторая копия
// разошлась бы с первой в первую же неделю: достаточно добавить поле в одном
// месте. Поэтому схема здесь, и её читают оба.

import { z } from "zod";

export const POINT_TYPES = ["CHARGING_STATION", "POWERBANK", "GENERATION", "MIXED"] as const;

export const connectorSchema = z.object({
  type: z.enum(["CCS2", "CHAdeMO", "TYPE2", "TYPE1", "TESLA", "GB_T", "SCHUKO"]),
  powerKw: z.number().positive().max(1000),
  currentAc: z.boolean(),
  quantity: z.number().int().min(1).max(100),
});

export const stepTariffSchema = z.object({
  label: z.string().max(80).nullable().optional(),
  fromMinute: z.number().int().min(0).max(1440),
  toMinute: z.number().int().min(0).max(1440),
  priceFiat: z.number().min(0).max(9999).nullable().optional(),
  currency: z.string().length(3).optional(),
  priceTokens: z.number().min(0).max(9999).nullable().optional(),
  idleFeePerMin: z.number().min(0).max(999).nullable().optional(),
  coopDiscount: z.number().int().min(0).max(100).optional(),
});

export const STEP_NAMES = [
  "type",
  "address",
  "equipment",
  "tariffs",
  "payment",
  "connection",
  "hours",
  "publish",
] as const;

export const stepPayloadSchema = z.object({
  type: z.enum(POINT_TYPES).optional(),
  name: z.string().trim().min(2).max(160).optional(),
  country: z.string().length(2).optional(),
  city: z.string().trim().max(120).optional(),
  addressLine: z.string().trim().max(240).optional(),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  gridZoneId: z.string().nullable().optional(),
  howToFind: z.string().trim().max(1000).optional(),
  energySource: z.enum(["SOLAR", "WIND", "BIOGAS", "HYDRO", "GRID", "MIXED"]).optional(),
  goCertificateRef: z.string().max(200).nullable().optional(),
  storageKwh: z.number().min(0).max(1_000_000).nullable().optional(),
  connectors: z.array(connectorSchema).max(50).optional(),
  tariffs: z.array(stepTariffSchema).max(24).optional(),
  paymentMethods: z.array(z.string().max(40)).max(10).optional(),
  visibility: z.enum(["PUBLIC", "COOP_MEMBERS", "OWN_CLIENTS"]).optional(),
  amenities: z.array(z.string().max(40)).max(20).optional(),
  ocppVersion: z.string().max(10).nullable().optional(),
  meterId: z.string().max(80).nullable().optional(),
  open24: z.boolean().optional(),
  openHours: z.unknown().optional(),
  holidayNote: z.string().max(500).nullable().optional(),
  logoUrl: z.string().url().max(500).nullable().optional(),
  pinColor: z.string().max(20).nullable().optional(),
  description: z.string().max(2000).nullable().optional(),
});

/** Шаг мастера в серверном действии: идентификатор пункта лежит в теле. */
export const stepSchema = z.object({
  pointId: z.string().min(1),
  step: z.enum(STEP_NAMES),
  payload: stepPayloadSchema,
});

/** Тот же шаг в `PATCH /v1/points/{id}`: идентификатор лежит в адресе. */
export const stepBodySchema = z.object({
  step: z.enum(STEP_NAMES),
  payload: stepPayloadSchema,
});

export type StepPayloadInput = z.infer<typeof stepPayloadSchema>;
