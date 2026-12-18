// Что хранилище принесло — и что собирается сделать дальше.
//
// Владелец 2026-12-18: «мы будем показывать в облаке, в бухгалтерии для
// каждого клиента, сколько чего получается, сколько у него профита и сколько
// электроэнергии у него запасов». Это и есть тот отчёт: запас сейчас, что
// запасено и отдано за период, что это дало деньгами, и план на сутки вперёд.
//
// Прецедента и статистики ещё нет, поэтому отчёт честно называет, откуда
// взяты цены плана: биржевой прогноз зоны, наша собственная история сделок по
// часам или одна цена зоны на все часы. Чем дольше площадка работает, тем
// лучше второй источник — ради этого статистика и копится.

import type { Prisma, PrismaClient } from "@prisma/client";

import { num, numOrNull } from "@/lib/exchange/decimal";
import { roundKwh, roundPrice } from "@/lib/exchange/precision";
import { prisma } from "@/lib/prisma";

import { buildStoragePlan, type StoragePlan } from "./plan";
import { releasableKwh, roomUnderCeilingKwh } from "./release-service";

type Db = PrismaClient | Prisma.TransactionClient;

export type PriceSource = "forecast" | "history" | "flat" | "none";

export type StorageReport = {
  assetId: string;
  name: string;
  currency: string;
  planOn: boolean;
  chargeBelowPrice: number | null;
  dischargeAbovePrice: number | null;
  maxSocPct: number;
  reserveSocPct: number;
  capacityKwh: number;
  storedKwh: number;
  socPct: number;
  /** Сколько можно отдать прямо сейчас, не трогая резерв. */
  releasableKwh: number;
  /** Сколько ещё влезет до потолка заряда. */
  roomKwh: number;
  /** За период: запасено своей выработкой и отдано на рынок. */
  bankedKwh: number;
  releasedKwh: number;
  /** Деньгами: выручка от проданного этим объектом за тот же период. */
  soldKwh: number;
  revenueNet: number;
  priceSource: PriceSource;
  plan: StoragePlan;
};

function amountOf(row: { after: unknown }): number {
  const after = row.after;
  if (!after || typeof after !== "object") return 0;
  const value = (after as Record<string, unknown>).amountKwh;
  return typeof value === "number" ? value : 0;
}

/**
 * Ряд цен на сутки вперёд: сначала прогноз зоны, затем наша история сделок по
 * часам суток, затем одна цена зоны на все часы. Возвращает и то, откуда он
 * взят, — страница об этом говорит вслух.
 */
export async function priceCurve(
  zoneId: string,
  hours: number,
  now: Date,
  db: Db = prisma,
): Promise<{ points: { at: Date; price: number }[]; source: PriceSource }> {
  const forecast = await db.zoneSpotPrice.findMany({
    where: { zoneId, intervalStart: { gte: now } },
    orderBy: { intervalStart: "asc" },
    take: hours,
    select: { intervalStart: true, price: true },
  });
  if (forecast.length > 0) {
    return {
      points: forecast.map((row) => ({ at: row.intervalStart, price: num(row.price) })),
      source: "forecast",
    };
  }

  // Своя история: средняя цена сделки по часу суток за последние 30 дней.
  const monthAgo = new Date(now.getTime() - 30 * 24 * 3_600_000);
  const trades = await db.trade.findMany({
    where: { zoneId, executedAt: { gte: monthAgo } },
    select: { executedAt: true, price: true },
    take: 5000,
  });

  if (trades.length > 0) {
    const byHour = new Map<number, { total: number; count: number }>();
    for (const trade of trades) {
      const hour = trade.executedAt.getUTCHours();
      const slot = byHour.get(hour) ?? { total: 0, count: 0 };
      slot.total += num(trade.price);
      slot.count += 1;
      byHour.set(hour, slot);
    }
    const points: { at: Date; price: number }[] = [];
    for (let step = 0; step < hours; step += 1) {
      const at = new Date(now.getTime() + step * 3_600_000);
      const slot = byHour.get(at.getUTCHours());
      if (!slot) continue;
      points.push({ at, price: roundPrice(slot.total / slot.count) });
    }
    if (points.length > 0) return { points, source: "history" };
  }

  const zone = await db.gridZone.findUnique({
    where: { id: zoneId },
    select: { spotPrice: true },
  });
  const flat = numOrNull(zone?.spotPrice ?? null);
  if (flat == null) return { points: [], source: "none" };

  return {
    points: Array.from({ length: hours }, (_, step) => ({
      at: new Date(now.getTime() + step * 3_600_000),
      price: flat,
    })),
    source: "flat",
  };
}

/** Отчёт по одному хранилищу: запас, движение за период, деньги и план. */
export async function readStorageReport(
  assetId: string,
  now = new Date(),
  days = 30,
  db: Db = prisma,
): Promise<StorageReport> {
  const asset = await db.asset.findUniqueOrThrow({
    where: { id: assetId },
    include: { gridZone: { select: { id: true, currency: true } } },
  });

  const since = new Date(now.getTime() - days * 24 * 3_600_000);

  const [moves, sold, curve] = await Promise.all([
    db.auditLog.findMany({
      where: {
        entity: "Asset",
        entityId: assetId,
        action: { in: ["storage.banked", "storage.released", "dispatch.reserve.charged"] },
        at: { gte: since },
      },
      select: { action: true, after: true },
    }),
    db.trade.findMany({
      where: {
        executedAt: { gte: since },
        sellOrder: { wallet: { tokens: { some: { assetId } } } },
        zoneId: asset.gridZoneId,
      },
      select: { amountKwh: true, price: true },
      take: 5000,
    }),
    priceCurve(asset.gridZoneId, 24, now, db),
  ]);

  const bankedKwh = roundKwh(
    moves
      .filter((row) => row.action !== "storage.released")
      .reduce((total, row) => total + amountOf(row), 0),
  );
  const releasedKwh = roundKwh(
    moves
      .filter((row) => row.action === "storage.released")
      .reduce((total, row) => total + amountOf(row), 0),
  );

  const soldKwh = roundKwh(sold.reduce((total, row) => total + num(row.amountKwh), 0));
  const revenueNet = roundPrice(
    sold.reduce((total, row) => total + num(row.amountKwh) * num(row.price), 0),
  );

  const capacityKwh = numOrNull(asset.storageKwh) ?? 0;
  const storedKwh = num(asset.storedKwh);

  const plan = buildStoragePlan({
    capacityKwh,
    storedKwh,
    powerKw: num(asset.capacityKw),
    intervalMinutes: 60,
    rule: {
      chargeBelowPrice: numOrNull(asset.chargeBelowPrice),
      dischargeAbovePrice: numOrNull(asset.dischargeAbovePrice),
      minSocPct: asset.reserveSocPct,
      maxSocPct: asset.maxSocPct,
    },
    prices: curve.points,
  });

  return {
    assetId,
    name: asset.name,
    currency: asset.gridZone.currency,
    planOn: asset.storagePlanOn,
    chargeBelowPrice: numOrNull(asset.chargeBelowPrice),
    dischargeAbovePrice: numOrNull(asset.dischargeAbovePrice),
    maxSocPct: asset.maxSocPct,
    reserveSocPct: asset.reserveSocPct,
    capacityKwh,
    storedKwh,
    socPct: capacityKwh > 0 ? Math.round((storedKwh / capacityKwh) * 100) : 0,
    releasableKwh: releasableKwh(asset),
    roomKwh: roomUnderCeilingKwh(asset),
    bankedKwh,
    releasedKwh,
    soldKwh,
    revenueNet,
    priceSource: curve.source,
    plan,
  };
}
