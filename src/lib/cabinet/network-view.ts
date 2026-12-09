// Кабинет сети зарядок, читающая половина — ТЗ §28 (карточка сети), §29
// (пункты), §47 (сотруднику отдают часть сети).
//
// До 2026-12-09 оба ответа жили внутри страниц: «мои сети» в доме кабинета,
// «какие пункты мне видно» — в странице пунктов. Методу `/v1` переспросить их
// было нечем, а копия правила §47 разошлась бы с оригиналом в первую же
// неделю. Поэтому ответ один, и его зовут и страница, и метод.

import { prisma } from "@/lib/prisma";
import { visiblePointIds } from "@/lib/staff/staff-service";

export interface NetworkRow {
  id: string;
  slug: string;
  displayName: string;
  description: string | null;
  websiteUrl: string | null;
  logoUrl: string | null;
  email: string | null;
  phone: string | null;
  /** §54 — опубликованный тариф сети; null означает «цены нет». */
  pricePerKwh: number | null;
  currency: string | null;
  priceUpdatedAt: string | null;
  points: number;
}

const SELECT = {
  id: true,
  slug: true,
  displayName: true,
  description: true,
  websiteUrl: true,
  logoUrl: true,
  email: true,
  phone: true,
  pricePerKwh: true,
  priceCurrency: true,
  priceUpdatedAt: true,
  _count: { select: { points: true } },
} as const;

type Row = {
  id: string;
  slug: string;
  displayName: string;
  description: string | null;
  websiteUrl: string | null;
  logoUrl: string | null;
  email: string | null;
  phone: string | null;
  pricePerKwh: unknown;
  priceCurrency: string | null;
  priceUpdatedAt: Date | null;
  _count: { points: number };
};

export function networkView(row: Row): NetworkRow {
  return {
    id: row.id,
    slug: row.slug,
    displayName: row.displayName,
    description: row.description,
    websiteUrl: row.websiteUrl,
    logoUrl: row.logoUrl,
    email: row.email,
    phone: row.phone,
    pricePerKwh: row.pricePerKwh == null ? null : Number(row.pricePerKwh),
    currency: row.priceCurrency,
    priceUpdatedAt: row.priceUpdatedAt?.toISOString() ?? null,
    points: row._count.points,
  };
}

/** Сети, которые этот человек заявил своими (§28 «Владелец»). */
export async function readMyNetworks(userId: string): Promise<NetworkRow[]> {
  const rows = await prisma.chargerOperator.findMany({
    where: { claimedById: userId },
    orderBy: { displayName: "asc" },
    select: SELECT,
  });
  return rows.map(networkView);
}

/** Одна сеть по идентификатору, если она этого человека. */
export async function readMyNetwork(
  operatorId: string,
  userId: string,
): Promise<NetworkRow | null> {
  const row = await prisma.chargerOperator.findFirst({
    where: { id: operatorId, claimedById: userId },
    select: SELECT,
  });
  return row ? networkView(row) : null;
}

/**
 * Видно ли этому человеку этот пункт этой сети (§47).
 *
 * Тот же вопрос, что у `readNetworkPoints`, только про один пункт: страница
 * мастера и `GET /v1/points/{id}` должны отвечать на него одинаково.
 */
export async function maySeePoint(
  operatorId: string,
  pointId: string,
  user: { id: string; role: "USER" | "ADMIN" },
  claimedById: string | null,
): Promise<boolean> {
  if (claimedById === user.id || user.role === "ADMIN") return true;
  // `null` — сотруднику отдана вся сеть; пустой список — ни одного пункта.
  const scope = await visiblePointIds(operatorId, user.id);
  return scope === null ? true : scope.includes(pointId);
}

export interface PointRow {
  id: string;
  name: string;
  type: string;
  status: string;
  city: string | null;
  country: string | null;
  connectors: number;
  publishedAt: string | null;
  createdAt: string;
}

/**
 * Пункты сети так, как их видит этот человек.
 *
 * `null` — не видно ничего: сети нет, либо человек ей никто, либо сотруднику
 * не отдали ни одного пункта. Владелец и оператор платформы видят все.
 */
export async function readNetworkPoints(
  operatorId: string,
  user: { id: string; role: "USER" | "ADMIN" },
): Promise<PointRow[] | null> {
  const operator = await prisma.chargerOperator.findUnique({
    where: { id: operatorId },
    select: { id: true, claimedById: true },
  });
  if (!operator) return null;

  const isOwner = operator.claimedById === user.id || user.role === "ADMIN";
  // §47 — `null` из `visiblePointIds` значит «весь список», пустой массив —
  // «ни одного».
  const scope = isOwner ? null : await visiblePointIds(operatorId, user.id);
  if (!isOwner && Array.isArray(scope) && scope.length === 0) return null;

  const rows = await prisma.acceptancePoint.findMany({
    where: { operatorId, ...(scope ? { id: { in: scope } } : {}) },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      name: true,
      type: true,
      status: true,
      city: true,
      country: true,
      publishedAt: true,
      createdAt: true,
      _count: { select: { connectors: true } },
    },
  });

  return rows.map((p) => ({
    id: p.id,
    name: p.name,
    type: p.type,
    status: p.status,
    city: p.city,
    country: p.country,
    connectors: p._count.connectors,
    publishedAt: p.publishedAt?.toISOString() ?? null,
    createdAt: p.createdAt.toISOString(),
  }));
}
