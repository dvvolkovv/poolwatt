// Лоты хранилищ — этап 4 единого ТЗ, шаги 1 и 2: «энергия из power banks
// выставляется лотами на энергетической бирже… сетевые и сбытовые компании
// покупают энергию из хранилищ в нужные им часы через API биржи».
//
// Лот — обязательство, а не склад. Продавец обещает отдать N кВт·ч из своих
// хранилищ одной зоны в окне из нескольких интервалов по цене за кВт·ч.
// Покупатель платит за фактически поставленное: деньги держатся в резерве его
// кошелька и списываются долями по мере поставки, а остаток возвращается при
// закрытии окна. Штрафа за недопоставку нет — штраф это договор и право,
// которых у нас нет, — зато есть надёжность продавца на доске.
//
// Обещать больше, чем могут батареи, нельзя: лот упирается в полезную ёмкость
// действующих хранилищ за вычетом того, что уже обещано лотами с
// пересекающимся окном. Заряд в будущем окне не знает никто, а ёмкость —
// знает, и это единственная честная граница обещания.

import {
  AssetKind,
  AssetStatus,
  Prisma,
  StorageLotStatus,
  type PrismaClient,
} from "@prisma/client";

import { writeAudit } from "@/lib/exchange/audit";
import { num, numOrNull } from "@/lib/exchange/decimal";
import { DEFAULT_FEE_RATES, tradeFee } from "@/lib/exchange/fees";
import { resolveFeeRates } from "@/lib/pricing/fee-plan-service";
import { floorKwh, isKwhDust, roundKwh, roundMoney } from "@/lib/exchange/precision";
import { transferTokens } from "@/lib/exchange/token-registry";
import { getOrCreateWallet } from "@/lib/exchange/wallet-service";
import { prisma } from "@/lib/prisma";

import { releasableKwh, releaseFromStorage } from "./release-service";

type Db = PrismaClient | Prisma.TransactionClient;

export class LotError extends Error {}

/** Дольше суток обещать нельзя: окно — это «нужные им часы», а не неделя. */
const MAX_WINDOW_HOURS = 24;

const MS_PER_MINUTE = 60_000;

/** Хранилища продавца в зоне: только действующие и только с ёмкостью. */
async function storageAssets(db: Db, sellerUserId: string, zoneId: string) {
  return db.asset.findMany({
    where: {
      gridZoneId: zoneId,
      status: AssetStatus.ACTIVE,
      kind: { in: [AssetKind.STORAGE, AssetKind.MIXED] },
      company: { ownerUserId: sellerUserId },
    },
    orderBy: { createdAt: "asc" },
  });
}

/**
 * Полезная ёмкость хранилищ: корпус за вычетом неприкосновенного запаса и
 * всего, что выше потолка заряда. Обещать можно только её.
 */
export async function usableStorageKwh(
  sellerUserId: string,
  zoneId: string,
  db: Db = prisma,
): Promise<number> {
  const assets = await storageAssets(db, sellerUserId, zoneId);
  return roundKwh(
    assets.reduce((sum, asset) => {
      const capacity = numOrNull(asset.storageKwh) ?? 0;
      const span = Math.max(0, Math.min(100, asset.maxSocPct) - Math.max(0, asset.reserveSocPct));
      return sum + (capacity * span) / 100;
    }, 0),
  );
}

/** Сколько уже обещано лотами, чьё окно пересекается с этим. */
async function promisedKwh(
  sellerUserId: string,
  zoneId: string,
  windowStart: Date,
  windowEnd: Date,
  db: Db = prisma,
): Promise<number> {
  const lots = await db.storageLot.findMany({
    where: {
      sellerUserId,
      zoneId,
      status: { in: [StorageLotStatus.OPEN, StorageLotStatus.SOLD] },
      windowStart: { lt: windowEnd },
      windowEnd: { gt: windowStart },
    },
    select: { offeredKwh: true, deliveredKwh: true },
  });
  return roundKwh(
    lots.reduce((sum, lot) => sum + Math.max(0, num(lot.offeredKwh) - num(lot.deliveredKwh)), 0),
  );
}

/** Сколько ещё можно обещать на это окно. */
export async function freeCapacityKwh(
  sellerUserId: string,
  zoneId: string,
  windowStart: Date,
  windowEnd: Date,
  db: Db = prisma,
): Promise<number> {
  const [usable, promised] = await Promise.all([
    usableStorageKwh(sellerUserId, zoneId, db),
    promisedKwh(sellerUserId, zoneId, windowStart, windowEnd, db),
  ]);
  return Math.max(0, roundKwh(usable - promised));
}

export interface CreateLotArgs {
  zoneId: string;
  windowStart: Date;
  windowEnd: Date;
  offeredKwh: number;
  pricePerKwh: number;
  now?: Date;
}

export async function createLot(sellerUserId: string, args: CreateLotArgs) {
  const now = args.now ?? new Date();
  const offeredKwh = roundKwh(args.offeredKwh);
  const pricePerKwh = Number(args.pricePerKwh);

  if (!(offeredKwh > 0)) throw new LotError("Объём лота должен быть больше нуля");
  if (!(pricePerKwh > 0)) throw new LotError("Цена лота должна быть больше нуля");

  const zone = await prisma.gridZone.findUnique({ where: { id: args.zoneId } });
  if (!zone) throw new LotError("Такой торговой зоны нет");

  const spanMs = args.windowEnd.getTime() - args.windowStart.getTime();
  if (spanMs <= 0) throw new LotError("Окно поставки пустое");
  if (spanMs > MAX_WINDOW_HOURS * 60 * MS_PER_MINUTE) {
    throw new LotError("Окно поставки не может быть длиннее суток");
  }
  const intervalMs = zone.intervalMinutes * MS_PER_MINUTE;
  if (spanMs % intervalMs !== 0 || args.windowStart.getTime() % intervalMs !== 0) {
    throw new LotError("Окно поставки должно ложиться на интервалы зоны");
  }
  if (args.windowStart.getTime() <= now.getTime()) {
    throw new LotError("Окно поставки должно быть в будущем");
  }

  const free = await freeCapacityKwh(sellerUserId, args.zoneId, args.windowStart, args.windowEnd);
  if (offeredKwh > free) {
    throw new LotError(
      free > 0
        ? `На это окно свободно ${free} кВт·ч: остальное уже обещано другими лотами`
        : "В этой зоне у вас нет действующих хранилищ со свободной ёмкостью",
    );
  }

  const lot = await prisma.storageLot.create({
    data: {
      sellerUserId,
      zoneId: args.zoneId,
      windowStart: args.windowStart,
      windowEnd: args.windowEnd,
      offeredKwh: new Prisma.Decimal(offeredKwh),
      pricePerKwh: new Prisma.Decimal(pricePerKwh),
      currency: zone.currency,
    },
  });
  await writeAudit(prisma, {
    actor: sellerUserId,
    entity: "StorageLot",
    entityId: lot.id,
    action: "lot.created",
    after: {
      offeredKwh,
      pricePerKwh,
      windowStart: args.windowStart.toISOString(),
      windowEnd: args.windowEnd.toISOString(),
    },
  });
  return lot;
}

export async function cancelLot(sellerUserId: string, lotId: string) {
  const changed = await prisma.storageLot.updateMany({
    where: { id: lotId, sellerUserId, status: StorageLotStatus.OPEN },
    data: { status: StorageLotStatus.CANCELLED, cancelledAt: new Date() },
  });
  if (changed.count === 0) throw new LotError("Отменить можно только свой непроданный лот");
  await writeAudit(prisma, {
    actor: sellerUserId,
    entity: "StorageLot",
    entityId: lotId,
    action: "lot.cancelled",
  });
}

export interface BuyLotArgs {
  purpose?: string | null;
  idempotencyKey: string;
}

/**
 * Купить лот: деньги покупателя уходят в резерв целиком, лот закрывается от
 * других. Резерв — это обещание заплатить, а не платёж: списывается он долями
 * по мере поставки, и остаток возвращается при закрытии окна.
 */
export async function buyLot(buyerUserId: string, lotId: string, args: BuyLotArgs) {
  const existing = await prisma.storageLot.findUnique({
    where: { buyKey: args.idempotencyKey },
  });
  if (existing) {
    if (existing.id !== lotId || existing.buyerUserId !== buyerUserId) {
      throw new LotError("Этот ключ идемпотентности уже израсходован другой покупкой");
    }
    return existing;
  }

  const lot = await prisma.storageLot.findUnique({ where: { id: lotId } });
  if (!lot) throw new LotError("Такого лота нет");
  if (lot.sellerUserId === buyerUserId) throw new LotError("Свой лот купить нельзя");
  if (lot.status !== StorageLotStatus.OPEN) throw new LotError("Лот уже не продаётся");

  const cost = roundMoney(num(lot.offeredKwh) * num(lot.pricePerKwh));
  const wallet = await getOrCreateWallet(buyerUserId, lot.zoneId);

  try {
    return await prisma.$transaction(async (tx) => {
      // Резерв ставится по строке кошелька, прочитанной в этой же транзакции:
      // два покупателя, пришедшие разом, встают в очередь на эту строку.
      const fresh = await tx.wallet.findUniqueOrThrow({ where: { id: wallet.id } });
      const available = roundMoney(num(fresh.fiatBalance) - num(fresh.reservedFiat));
      if (available < cost) {
        throw new LotError(
          `Не хватает средств: лот стоит ${cost} ${lot.currency}, свободно ${available}`,
        );
      }

      const taken = await tx.storageLot.updateMany({
        where: { id: lotId, status: StorageLotStatus.OPEN },
        data: {
          status: StorageLotStatus.SOLD,
          buyerUserId,
          boughtAt: new Date(),
          purpose: args.purpose ?? null,
          reservedFiat: new Prisma.Decimal(cost),
          buyKey: args.idempotencyKey,
        },
      });
      if (taken.count === 0) throw new LotError("Лот уже не продаётся");

      await tx.wallet.update({
        where: { id: wallet.id },
        data: { reservedFiat: { increment: new Prisma.Decimal(cost) } },
      });
      await writeAudit(tx, {
        actor: buyerUserId,
        entity: "StorageLot",
        entityId: lotId,
        action: "lot.bought",
        after: { cost, purpose: args.purpose ?? null },
      });
      return tx.storageLot.findUniqueOrThrow({ where: { id: lotId } });
    });
  } catch (err) {
    // Уникальный `buyKey` — второй рубеж идемпотентности: одновременный повтор
    // того же ключа получает не ошибку базы, а свою же покупку.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") {
      const saved = await prisma.storageLot.findUnique({ where: { buyKey: args.idempotencyKey } });
      if (saved) return saved;
    }
    throw err;
  }
}

async function sellerFeePct(sellerUserId: string): Promise<number> {
  const company = await prisma.company.findFirst({
    where: { ownerUserId: sellerUserId },
    select: { id: true },
  });
  const rates = await resolveFeeRates(
    company ? { companyId: company.id } : { companyId: undefined, operatorId: undefined },
  ).catch(() => null);
  return (rates ?? DEFAULT_FEE_RATES).tradeFeePct;
}

export type LotDelivery = {
  lotId: string;
  intervalStart: string;
  amountKwh: number;
  price: number;
  fiatAmount: number;
  /** Чего не хватило: энергии в батарее, мощности или денег покупателя. */
  shortOf: "none" | "energy" | "money";
};

/**
 * Поставка по всем проданным лотам зоны на одном интервале.
 *
 * Доля окна считается от начала окна, а не от этого интервала: недоданное в
 * первый час догоняется во второй, иначе любая заминка оставалась бы
 * недопоставкой навсегда. Выше мощности объектов и выше остатка лота поставка
 * не идёт ни при каком догоне.
 */
export async function deliverLots(
  zoneId: string,
  intervalStart: Date,
): Promise<LotDelivery[]> {
  const zone = await prisma.gridZone.findUniqueOrThrow({ where: { id: zoneId } });
  const lots = await prisma.storageLot.findMany({
    where: {
      zoneId,
      status: StorageLotStatus.SOLD,
      windowStart: { lte: intervalStart },
      windowEnd: { gt: intervalStart },
    },
    orderBy: { boughtAt: "asc" },
  });

  const intervalMs = zone.intervalMinutes * MS_PER_MINUTE;
  const done: LotDelivery[] = [];

  for (const lot of lots) {
    if (!lot.buyerUserId) continue;

    const already = await prisma.storageLotDelivery.findUnique({
      where: { lotId_intervalStart: { lotId: lot.id, intervalStart } },
    });
    if (already) continue;

    const intervals = Math.max(
      1,
      Math.round((lot.windowEnd.getTime() - lot.windowStart.getTime()) / intervalMs),
    );
    const passed = Math.min(
      intervals,
      Math.floor((intervalStart.getTime() - lot.windowStart.getTime()) / intervalMs) + 1,
    );
    const offered = num(lot.offeredKwh);
    const delivered = num(lot.deliveredKwh);
    const due = Math.min(
      roundKwh((offered * passed) / intervals) - delivered,
      roundKwh(offered - delivered),
    );

    const price = num(lot.pricePerKwh);
    const assets = await storageAssets(prisma, lot.sellerUserId, zoneId);
    const buyerWallet = await getOrCreateWallet(lot.buyerUserId, zoneId);
    const sellerWallet = await getOrCreateWallet(lot.sellerUserId, zoneId);

    // Сколько энергии реально доступно и сколько денег реально есть. Деньги
    // считаются до того, как батарея отдала: вернуть энергию в хранилище
    // потом нельзя, это была бы вторая правда о том, где она лежит.
    const powerCap = roundKwh(
      assets.reduce((sum, asset) => sum + (num(asset.capacityKw) * zone.intervalMinutes) / 60, 0),
    );
    const energyCap = roundKwh(assets.reduce((sum, asset) => sum + releasableKwh(asset), 0));
    const moneyCap = floorKwh(
      (num(lot.reservedFiat) +
        Math.max(0, roundMoney(num(buyerWallet.fiatBalance) - num(buyerWallet.reservedFiat)))) /
        price,
    );

    const target = floorKwh(Math.max(0, Math.min(due, powerCap, energyCap, moneyCap)));
    const shortOf: LotDelivery["shortOf"] =
      target >= due - 0.0005 ? "none" : moneyCap < Math.min(due, powerCap, energyCap) ? "money" : "energy";

    if (isKwhDust(target)) {
      done.push({
        lotId: lot.id,
        intervalStart: intervalStart.toISOString(),
        amountKwh: 0,
        price,
        fiatAmount: 0,
        shortOf: due > 0 ? shortOf : "none",
      });
      continue;
    }

    const feePct = await sellerFeePct(lot.sellerUserId);

    const moved = await prisma.$transaction(async (tx) => {
      let left = target;
      let released = 0;
      for (const asset of assets) {
        if (isKwhDust(left)) break;
        const perAsset = floorKwh(
          Math.min(
            left,
            releasableKwh(asset),
            roundKwh((num(asset.capacityKw) * zone.intervalMinutes) / 60),
          ),
        );
        if (isKwhDust(perAsset)) continue;
        const got = await releaseFromStorage(tx, { assetId: asset.id, amountKwh: perAsset });
        released = roundKwh(released + got);
        left = roundKwh(left - got);
      }
      if (isKwhDust(released)) return 0;

      await transferTokens(tx, {
        fromWalletId: sellerWallet.id,
        toWalletId: buyerWallet.id,
        amountKwh: released,
      });

      const fiatAmount = roundMoney(released * price);
      const fee = tradeFee(fiatAmount, feePct);
      const fromHold = Math.min(num(lot.reservedFiat), fiatAmount);

      await tx.wallet.update({
        where: { id: buyerWallet.id },
        data: {
          fiatBalance: { decrement: new Prisma.Decimal(fiatAmount) },
          reservedFiat: { decrement: new Prisma.Decimal(fromHold) },
        },
      });
      await tx.wallet.update({
        where: { id: sellerWallet.id },
        data: { fiatBalance: { increment: new Prisma.Decimal(roundMoney(fiatAmount - fee)) } },
      });

      await tx.storageLotDelivery.create({
        data: {
          lotId: lot.id,
          intervalStart,
          amountKwh: new Prisma.Decimal(released),
          price: new Prisma.Decimal(price),
          fiatAmount: new Prisma.Decimal(fiatAmount),
          sellerFee: new Prisma.Decimal(fee),
        },
      });
      await tx.storageLot.update({
        where: { id: lot.id },
        data: {
          deliveredKwh: { increment: new Prisma.Decimal(released) },
          reservedFiat: { decrement: new Prisma.Decimal(fromHold) },
        },
      });
      await writeAudit(tx, {
        actor: "system",
        entity: "StorageLot",
        entityId: lot.id,
        action: "lot.delivered",
        after: { intervalStart: intervalStart.toISOString(), amountKwh: released, fiatAmount },
      });
      return released;
    });

    done.push({
      lotId: lot.id,
      intervalStart: intervalStart.toISOString(),
      amountKwh: moved,
      price,
      fiatAmount: roundMoney(moved * price),
      shortOf: moved >= due - 0.0005 ? "none" : shortOf,
    });
  }

  return done;
}

/**
 * Закрытие окон: проданный лот становится `SETTLED`, непроданный — `EXPIRED`.
 * Остаток резерва возвращается покупателю: за непоставленное не платят.
 */
export async function closeLots(now: Date = new Date()): Promise<{
  settled: number;
  expired: number;
}> {
  const due = await prisma.storageLot.findMany({
    where: {
      status: { in: [StorageLotStatus.OPEN, StorageLotStatus.SOLD] },
      windowEnd: { lte: now },
    },
  });

  let settled = 0;
  let expired = 0;

  for (const lot of due) {
    await prisma.$transaction(async (tx) => {
      if (lot.status === StorageLotStatus.SOLD && lot.buyerUserId) {
        const hold = num(lot.reservedFiat);
        if (hold > 0) {
          const wallet = await getOrCreateWallet(lot.buyerUserId, lot.zoneId, tx);
          await tx.wallet.update({
            where: { id: wallet.id },
            data: { reservedFiat: { decrement: new Prisma.Decimal(hold) } },
          });
        }
        await tx.storageLot.update({
          where: { id: lot.id },
          data: {
            status: StorageLotStatus.SETTLED,
            reservedFiat: new Prisma.Decimal(0),
            settledAt: now,
          },
        });
        await writeAudit(tx, {
          actor: "system",
          entity: "StorageLot",
          entityId: lot.id,
          action: "lot.settled",
          after: {
            deliveredKwh: num(lot.deliveredKwh),
            offeredKwh: num(lot.offeredKwh),
            returnedFiat: hold,
          },
        });
        settled += 1;
        return;
      }

      await tx.storageLot.update({
        where: { id: lot.id },
        data: { status: StorageLotStatus.EXPIRED, settledAt: now },
      });
      expired += 1;
    });
  }

  return { settled, expired };
}

/**
 * Надёжность продавца: доля поставленного по закрытым лотам, в процентах.
 * `null` — закрытых лотов ещё нет, и выдумывать за продавца сто процентов
 * нельзя: покупатель должен видеть «нет истории», а не «идеально».
 */
export async function sellerReliability(sellerUserId: string): Promise<number | null> {
  const rows = await prisma.storageLot.findMany({
    where: { sellerUserId, status: StorageLotStatus.SETTLED },
    select: { offeredKwh: true, deliveredKwh: true },
  });
  if (rows.length === 0) return null;
  const promised = rows.reduce((sum, row) => sum + num(row.offeredKwh), 0);
  const delivered = rows.reduce((sum, row) => sum + num(row.deliveredKwh), 0);
  if (!(promised > 0)) return null;
  return Math.round((delivered / promised) * 1000) / 10;
}

/**
 * Зоны, где продавцу есть чем торговать: действующие хранилища с полезной
 * ёмкостью. Без этого форма лота предлагала бы зоны, в которых обещать нечем.
 */
export async function readSellerZones(sellerUserId: string): Promise<
  { zoneId: string; code: string; name: string; currency: string; usableKwh: number }[]
> {
  const assets = await prisma.asset.findMany({
    where: {
      status: AssetStatus.ACTIVE,
      kind: { in: [AssetKind.STORAGE, AssetKind.MIXED] },
      company: { ownerUserId: sellerUserId },
    },
    select: { gridZoneId: true },
    distinct: ["gridZoneId"],
  });

  const zones = await prisma.gridZone.findMany({
    where: { id: { in: assets.map((asset) => asset.gridZoneId) } },
    select: { id: true, code: true, name: true, currency: true },
    orderBy: { code: "asc" },
  });

  return Promise.all(
    zones.map(async (zone) => ({
      zoneId: zone.id,
      code: zone.code,
      name: zone.name,
      currency: zone.currency,
      usableKwh: await usableStorageKwh(sellerUserId, zone.id),
    })),
  );
}

export type LotView = {
  id: string;
  zoneCode: string;
  zoneName: string;
  currency: string;
  windowStart: string;
  windowEnd: string;
  offeredKwh: number;
  deliveredKwh: number;
  pricePerKwh: number;
  cost: number;
  status: StorageLotStatus;
  sellerName: string;
  reliabilityPct: number | null;
  purpose: string | null;
};

type LotRow = Prisma.StorageLotGetPayload<{
  include: { zone: { select: { code: true; name: true } }; seller: { select: { username: true } } };
}>;

function toView(lot: LotRow, reliabilityPct: number | null): LotView {
  return {
    id: lot.id,
    zoneCode: lot.zone.code,
    zoneName: lot.zone.name,
    currency: lot.currency,
    windowStart: lot.windowStart.toISOString(),
    windowEnd: lot.windowEnd.toISOString(),
    offeredKwh: num(lot.offeredKwh),
    deliveredKwh: num(lot.deliveredKwh),
    pricePerKwh: num(lot.pricePerKwh),
    cost: roundMoney(num(lot.offeredKwh) * num(lot.pricePerKwh)),
    status: lot.status,
    sellerName: lot.seller.username,
    reliabilityPct,
    purpose: lot.purpose,
  };
}

const WITH_NAMES = {
  zone: { select: { code: true, name: true } },
  seller: { select: { username: true } },
} as const;

async function withReliability(lots: LotRow[]): Promise<LotView[]> {
  const sellers = [...new Set(lots.map((lot) => lot.sellerUserId))];
  const pairs = await Promise.all(
    sellers.map(async (id) => [id, await sellerReliability(id)] as const),
  );
  const byId = new Map(pairs);
  return lots.map((lot) => toView(lot, byId.get(lot.sellerUserId) ?? null));
}

export interface OpenLotsFilter {
  zoneId?: string;
  zoneCode?: string;
  from?: Date;
  to?: Date;
  limit?: number;
}

/** Доска открытых лотов: что можно купить прямо сейчас. */
export async function readOpenLots(filter: OpenLotsFilter = {}): Promise<LotView[]> {
  const lots = await prisma.storageLot.findMany({
    where: {
      status: StorageLotStatus.OPEN,
      zoneId: filter.zoneId,
      zone: filter.zoneCode ? { code: filter.zoneCode.toUpperCase() } : undefined,
      windowStart: filter.from ? { gte: filter.from } : undefined,
      windowEnd: filter.to ? { lte: filter.to } : undefined,
    },
    include: WITH_NAMES,
    orderBy: [{ windowStart: "asc" }, { pricePerKwh: "asc" }],
    take: Math.min(200, filter.limit ?? 100),
  });
  return withReliability(lots);
}

export async function readMyLots(userId: string): Promise<{
  selling: LotView[];
  buying: LotView[];
}> {
  const [selling, buying] = await Promise.all([
    prisma.storageLot.findMany({
      where: { sellerUserId: userId },
      include: WITH_NAMES,
      orderBy: { windowStart: "desc" },
      take: 100,
    }),
    prisma.storageLot.findMany({
      where: { buyerUserId: userId },
      include: WITH_NAMES,
      orderBy: { windowStart: "desc" },
      take: 100,
    }),
  ]);
  return {
    selling: await withReliability(selling),
    buying: await withReliability(buying),
  };
}

/** Поставки по одному лоту — для кабинета и для API. */
export async function readLotDeliveries(lotId: string) {
  const rows = await prisma.storageLotDelivery.findMany({
    where: { lotId },
    orderBy: { intervalStart: "asc" },
  });
  return rows.map((row) => ({
    intervalStart: row.intervalStart.toISOString(),
    amountKwh: num(row.amountKwh),
    price: num(row.price),
    fiatAmount: num(row.fiatAmount),
  }));
}
