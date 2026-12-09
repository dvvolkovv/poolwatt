// Пункт целиком, как его видит мастер §29 — для `GET /v1/points/{id}`.
//
// Браузерный мастер читает строку сам, страницей. Небраузерному клиенту нужно
// то же самое одним ответом: на каком шаге пункт стоит, что в нём уже есть и
// чего не хватает для отправки на проверку (§29.4). Поэтому здесь и
// `missingRequiredFields` — иначе клиент считал бы обязательные поля сам и
// расходился бы с нами.

import { prisma } from "@/lib/prisma";
import { missingRequiredFields } from "@/lib/points/point-service";
import { maySeePoint } from "./network-view";

export interface PointDraft {
  id: string;
  operatorId: string;
  name: string;
  type: string;
  status: string;
  country: string | null;
  city: string | null;
  addressLine: string | null;
  latitude: number | null;
  longitude: number | null;
  gridZoneId: string | null;
  howToFind: string | null;
  energySource: string | null;
  goCertificateRef: string | null;
  storageKwh: number | null;
  open24: boolean;
  openHours: unknown;
  holidayNote: string | null;
  paymentMethods: string[];
  amenities: string[];
  ocppVersion: string | null;
  meterId: string | null;
  visibility: string;
  logoUrl: string | null;
  pinColor: string | null;
  description: string | null;
  submittedAt: string | null;
  publishedAt: string | null;
  connectors: {
    id: string;
    type: string;
    powerKw: number;
    currentAc: boolean;
    quantity: number;
    status: string;
  }[];
  tariffs: {
    id: string;
    label: string | null;
    fromMinute: number;
    toMinute: number;
    priceFiat: number | null;
    currency: string | null;
    priceTokens: number | null;
    idleFeePerMin: number | null;
    coopDiscount: number;
  }[];
  /** §29.4 — чего не хватает, чтобы отправить пункт на проверку. */
  missing: string[];
}

/**
 * `null` — пункта для этого человека нет: его нет вовсе, он чужой сети, или
 * сотруднику этот пункт не отдан (§47).
 */
export async function readPointDraft(
  pointId: string,
  user: { id: string; role: "USER" | "ADMIN" },
): Promise<PointDraft | null> {
  const point = await prisma.acceptancePoint.findUnique({
    where: { id: pointId },
    include: {
      operator: { select: { claimedById: true } },
      connectors: { orderBy: { id: "asc" } },
      tariffs: { orderBy: { fromMinute: "asc" } },
    },
  });
  if (!point) return null;
  if (!(await maySeePoint(point.operatorId, point.id, user, point.operator.claimedById))) {
    return null;
  }

  return {
    id: point.id,
    operatorId: point.operatorId,
    name: point.name,
    type: point.type,
    status: point.status,
    country: point.country,
    city: point.city,
    addressLine: point.addressLine,
    latitude: point.latitude,
    longitude: point.longitude,
    gridZoneId: point.gridZoneId,
    howToFind: point.howToFind,
    energySource: point.energySource,
    goCertificateRef: point.goCertificateRef,
    storageKwh: point.storageKwh == null ? null : Number(point.storageKwh),
    open24: point.open24,
    openHours: point.openHours,
    holidayNote: point.holidayNote,
    paymentMethods: point.paymentMethods,
    amenities: point.amenities,
    ocppVersion: point.ocppVersion,
    meterId: point.meterId,
    visibility: point.visibility,
    logoUrl: point.logoUrl,
    pinColor: point.pinColor,
    description: point.description,
    submittedAt: point.submittedAt?.toISOString() ?? null,
    publishedAt: point.publishedAt?.toISOString() ?? null,
    connectors: point.connectors.map((c) => ({
      id: c.id,
      type: c.type,
      powerKw: Number(c.powerKw),
      currentAc: c.currentAc,
      quantity: c.quantity,
      status: c.status,
    })),
    tariffs: point.tariffs.map((t) => ({
      id: t.id,
      label: t.label,
      fromMinute: t.fromMinute,
      toMinute: t.toMinute,
      priceFiat: t.priceFiat == null ? null : Number(t.priceFiat),
      currency: t.currency,
      priceTokens: t.priceTokens == null ? null : Number(t.priceTokens),
      idleFeePerMin: t.idleFeePerMin == null ? null : Number(t.idleFeePerMin),
      coopDiscount: t.coopDiscount,
    })),
    missing: await missingRequiredFields(point.id),
  };
}
