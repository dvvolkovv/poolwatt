// Отдача из хранилища — вторая половина диспетчера (этап 4 единого ТЗ).
//
// До этого модуля энергия в хранилище только входила: `routeTokens` ставил
// партии в статус `STORED`, и назад их не возвращал никто. Хранилище
// наполнялось и стояло, а владелец, купивший power bank, не получал с него
// ничего. Здесь запас возвращается в оборот и выставляется на биржу, когда
// час дорогой.
//
// Заряд из сети командой инвертору тут не делается и делаться не может: такой
// команды у нас нет (см. план в `plan.ts`). Зато «запасать, пока дёшево»
// исполняется честно другим способом — своей же выработкой, и это делает
// диспетчер продаж.

import {
  AssetKind,
  AssetStatus,
  EnergyTokenStatus,
  OrderSide,
  OrderType,
  Prisma,
  type PrismaClient,
} from "@prisma/client";

import { writeAudit } from "@/lib/exchange/audit";
import { num, numOrNull } from "@/lib/exchange/decimal";
import { OrderRejected, placeOrder } from "@/lib/exchange/order-service";
import { floorKwh, isKwhDust, roundKwh } from "@/lib/exchange/precision";
import { routeTokens, splitToken } from "@/lib/exchange/token-registry";
import { prisma } from "@/lib/prisma";

type Db = PrismaClient | Prisma.TransactionClient;

export class StorageError extends Error {}

/** Сколько можно отдать, не трогая неприкосновенный запас. */
export function releasableKwh(asset: {
  kind: AssetKind;
  storageKwh: unknown;
  storedKwh: unknown;
  reserveSocPct: number;
}): number {
  if (asset.kind !== AssetKind.STORAGE && asset.kind !== AssetKind.MIXED) return 0;
  const capacity = numOrNull(asset.storageKwh as never) ?? 0;
  const stored = num(asset.storedKwh as never);
  const floor = roundKwh((capacity * Math.min(100, Math.max(0, asset.reserveSocPct))) / 100);
  return Math.max(0, roundKwh(stored - floor));
}

/** Ключ, по которому повторный проход находит свою же работу. */
export function storageKey(assetId: string, intervalStart: Date): string {
  return `storage:${assetId}:${intervalStart.toISOString()}`;
}

/**
 * Вернуть запас в оборот: партии `STORED` снова становятся доступными, а
 * счётчик заряда объекта уменьшается ровно на отданное. Возвращает, сколько
 * кВт·ч удалось отдать — меньше запрошенного, если в хранилище нет столько.
 */
export async function releaseFromStorage(
  db: Db,
  args: { assetId: string; amountKwh: number },
): Promise<number> {
  let left = roundKwh(args.amountKwh);
  if (isKwhDust(left)) return 0;

  const batches = await db.energyToken.findMany({
    where: {
      storedInAssetId: args.assetId,
      status: EnergyTokenStatus.STORED,
    },
    orderBy: { mintedAt: "asc" },
  });

  let released = 0;
  for (const batch of batches) {
    if (isKwhDust(left)) break;
    const have = num(batch.amountKwh);
    const take = floorKwh(Math.min(left, have));
    if (isKwhDust(take)) continue;

    const whole = Math.abs(have - take) < 0.0005;
    const target = whole ? batch : await splitToken(db, batch.id, take);

    await db.energyToken.update({
      where: { id: target.id },
      data: {
        status: EnergyTokenStatus.AVAILABLE,
        storedInAssetId: null,
      },
    });

    left = roundKwh(left - take);
    released = roundKwh(released + take);
  }

  if (released > 0) {
    await db.asset.update({
      where: { id: args.assetId },
      data: { storedKwh: { decrement: new Prisma.Decimal(released) } },
    });
    await writeAudit(db, {
      actor: "system",
      entity: "Asset",
      entityId: args.assetId,
      action: "storage.released",
      after: { amountKwh: released },
    });
  }

  return released;
}

export type StorageRelease = {
  assetId: string;
  assetName: string;
  releasedKwh: number;
  price: number | null;
  orderId: string | null;
  replay: boolean;
  rejectReason: string | null;
};

export type StorageDispatchResult = {
  zoneId: string;
  intervalStart: string;
  price: number | null;
  releases: StorageRelease[];
  releasedKwh: number;
};

/**
 * Один проход по зоне: у каждого хранилища с включённым правилом, если час
 * дорогой, запас возвращается в оборот и выставляется на биржу.
 *
 * Цена предложения — цена зоны: порог решает «отдавать ли», а не «почём».
 * Ниже собственного минимума объекта (§30) предложение не опускается.
 */
export async function dispatchStorage(
  zoneId: string,
  intervalStart: Date,
): Promise<StorageDispatchResult> {
  const zone = await prisma.gridZone.findUniqueOrThrow({ where: { id: zoneId } });
  const price = numOrNull(zone.spotPrice);

  const assets = await prisma.asset.findMany({
    where: {
      gridZoneId: zoneId,
      status: AssetStatus.ACTIVE,
      storagePlanOn: true,
      kind: { in: [AssetKind.STORAGE, AssetKind.MIXED] },
    },
    orderBy: { createdAt: "asc" },
  });

  const releases: StorageRelease[] = [];

  for (const asset of assets) {
    const threshold = numOrNull(asset.dischargeAbovePrice);
    if (price == null || threshold == null || price < threshold) continue;

    const room = releasableKwh(asset);
    const stepKwh = roundKwh((num(asset.capacityKw) * zone.intervalMinutes) / 60);
    const wanted = floorKwh(Math.min(room, stepKwh));
    if (isKwhDust(wanted)) continue;

    const owner = await prisma.wallet.findFirst({
      where: { zoneId, tokens: { some: { storedInAssetId: asset.id } } },
      select: { ownerUserId: true },
    });
    if (!owner) continue;

    const offerPrice = Math.max(price, numOrNull(asset.minSalePrice) ?? 0);

    const released = await prisma.$transaction((tx) =>
      releaseFromStorage(tx, { assetId: asset.id, amountKwh: wanted }),
    );
    if (isKwhDust(released)) continue;

    try {
      const placed = await placeOrder({
        userId: owner.ownerUserId,
        zoneId,
        side: OrderSide.SELL,
        type: OrderType.LIMIT,
        amountKwh: released,
        limitPrice: offerPrice,
        intervalStart: null,
        idempotencyKey: storageKey(asset.id, intervalStart),
      });
      releases.push({
        assetId: asset.id,
        assetName: asset.name,
        releasedKwh: released,
        price: offerPrice,
        orderId: placed.orderId,
        replay: placed.idempotentReplay,
        rejectReason: placed.rejectReason,
      });
    } catch (err) {
      // Биржа не взяла предложение — запас уже в обороте и уйдёт следующим
      // проходом или рукой владельца. Возвращать его в хранилище нельзя:
      // это была бы вторая правда о том, где лежит энергия.
      releases.push({
        assetId: asset.id,
        assetName: asset.name,
        releasedKwh: released,
        price: offerPrice,
        orderId: null,
        replay: false,
        rejectReason: err instanceof OrderRejected ? err.reason : String(err),
      });
    }
  }

  const releasedKwh = roundKwh(releases.reduce((sum, r) => sum + r.releasedKwh, 0));

  if (releases.length > 0) {
    await writeAudit(prisma, {
      actor: "system",
      entity: "GridZone",
      entityId: zoneId,
      action: "storage.dispatch.ran",
      after: {
        intervalStart: intervalStart.toISOString(),
        assets: releases.length,
        releasedKwh,
      },
    });
  }

  return {
    zoneId,
    intervalStart: intervalStart.toISOString(),
    price,
    releases,
    releasedKwh,
  };
}

/** Куда этот объект складывает дешёвый час: в себя или в батарею рядом. */
export async function bankFor(
  asset: { id: string; companyId: string; gridZoneId: string; kind: AssetKind },
  db: Db = prisma,
): Promise<{
  id: string;
  storageKwh: Prisma.Decimal | null;
  storedKwh: Prisma.Decimal;
  maxSocPct: number;
  chargeBelowPrice: Prisma.Decimal | null;
  storagePlanOn: boolean;
} | null> {
  const select = {
    id: true,
    storageKwh: true,
    storedKwh: true,
    maxSocPct: true,
    chargeBelowPrice: true,
    storagePlanOn: true,
  } as const;

  if (asset.kind === AssetKind.STORAGE || asset.kind === AssetKind.MIXED) {
    const own = await db.asset.findUnique({ where: { id: asset.id }, select });
    return own?.storagePlanOn ? own : null;
  }

  // Панели на крыше и батарея в доме — два объекта одного участника. Иначе
  // дом не смог бы запасать собственную выработку, а ради этого всё и есть.
  const neighbour = await db.asset.findFirst({
    where: {
      companyId: asset.companyId,
      gridZoneId: asset.gridZoneId,
      status: AssetStatus.ACTIVE,
      storagePlanOn: true,
      kind: { in: [AssetKind.STORAGE, AssetKind.MIXED] },
    },
    orderBy: { createdAt: "asc" },
    select,
  });
  return neighbour;
}

/** Сколько ещё влезет, не перебирая потолок заряда. */
export function roomUnderCeilingKwh(bank: {
  storageKwh: Prisma.Decimal | null;
  storedKwh: Prisma.Decimal;
  maxSocPct: number;
}): number {
  const capacity = numOrNull(bank.storageKwh) ?? 0;
  if (!(capacity > 0)) return 0;
  const ceiling = roundKwh((capacity * Math.min(100, Math.max(0, bank.maxSocPct))) / 100);
  return Math.max(0, roundKwh(ceiling - num(bank.storedKwh)));
}

/**
 * Запасти выработку дешёвого часа вместо продажи. Это и есть честная половина
 * «ночью заряжаем»: команды инвертору нет, но собственная выработка в дешёвый
 * час уходит в батарею, а не на рынок по низкой цене.
 *
 * Партии перечитываются внутри транзакции: до этого шага их мог поделить
 * резерв заряда, и считать по старым суммам нельзя.
 */
export async function bankCheapGeneration(args: {
  assetId: string;
  bankAssetId: string;
  intervalStart: Date;
  amountKwh: number;
}): Promise<number> {
  let left = floorKwh(args.amountKwh);
  if (isKwhDust(left)) return 0;

  return prisma.$transaction(async (tx) => {
    const batches = await tx.energyToken.findMany({
      where: {
        assetId: args.assetId,
        intervalStart: args.intervalStart,
        status: EnergyTokenStatus.AVAILABLE,
        ownerWalletId: { not: null },
      },
      orderBy: { mintedAt: "asc" },
    });

    let banked = 0;
    for (const batch of batches) {
      if (isKwhDust(left)) break;
      const take = floorKwh(Math.min(left, num(batch.amountKwh)));
      if (isKwhDust(take)) continue;
      await routeTokens(tx, {
        tokenId: batch.id,
        amountKwh: take,
        target: { kind: "storage", assetId: args.bankAssetId },
      });
      left = roundKwh(left - take);
      banked = roundKwh(banked + take);
    }

    if (banked > 0) {
      await writeAudit(tx, {
        actor: "system",
        entity: "Asset",
        entityId: args.bankAssetId,
        action: "storage.banked",
        after: {
          amountKwh: banked,
          fromAssetId: args.assetId,
          intervalStart: args.intervalStart.toISOString(),
        },
      });
    }
    return banked;
  });
}
