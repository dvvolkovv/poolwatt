// Расчёт пачками — вторая половина §17.
//
// Матчер (`engine.ts`) отдаёт сюда то, что уже случилось в памяти: заявки и
// сделки. Задача расчёта — положить это в Postgres так, чтобы на пачку
// приходилась **одна транзакция и считанные обращения**, а не десяток
// обращений на сделку, как в `order-service.ts`.
//
// Что батчится: строки заявок, сделок, чеков и журнала — `createMany`;
// кошельки (деньги, оба удержания и баланс кВт·ч) и остатки мейкеров — одним
// `UPDATE ... FROM (VALUES …)` на всю пачку; партии продавцов — одним чтением.
// Обращений к базе на пачку поэтому постоянное число: они не растут ни с
// числом сделок, ни с числом участников.
//
// Что не батчится намеренно: **принадлежность партии сделке**. У каждой сделки
// свои партии (`soldTradeId`), и по ним §30 прослеживает выручку до объекта,
// который эти кВт·ч выработал. Слить это в одну строку — потерять связь, то
// есть сэкономить запись ценой происхождения энергии. Раскладка идёт по сделке,
// но в памяти, а в базу уходит тремя запросами. Расчёт асинхронный: он может
// отставать от приёма, и это нормально — заявка уже принята журналом.

import { EnergyTokenStatus, OrderSide, OrderStatus, Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { newVerifyCode } from "@/lib/receipts/receipt-number";

import { writeAuditMany } from "./audit";
import { num } from "./decimal";
import { DEFAULT_FEE_RATES, splitTradeFees } from "./fees";
import type { Pending, PendingFill, PendingOrder } from "./engine";
import { isKwhDust, notional as notionalOf, roundKwh, roundMoney } from "./precision";
import { InsufficientTokensError, SPENDABLE_STATUSES } from "./token-registry";

export interface SettleBatchResult {
  orders: number;
  trades: number;
  kwh: number;
  /** Номера журнала, которые эта пачка закрыла. */
  seqs: number[];
  skipped: number;
}

type TokenRow = Prisma.EnergyTokenGetPayload<Record<string, never>>;

type MakerInfo = { id: string; walletId: string; side: OrderSide; reservedFiat: number };

/** Номера чеков берутся одним обращением на пачку, а не по одному на чек. */
async function receiptNumbers(
  tx: Prisma.TransactionClient,
  count: number,
  now: Date,
): Promise<string[]> {
  if (count === 0) return [];
  const rows = await tx.$queryRaw<{ nextval: bigint }[]>`
    SELECT nextval('receipt_number_seq') FROM generate_series(1, ${count})
  `;
  return rows.map((row) => `PW-${now.getUTCFullYear()}-${String(Number(row.nextval)).padStart(6, "0")}`);
}

export interface TokenMove {
  sellerWalletId: string;
  buyerWalletId: string;
  amountKwh: number;
  tradeId: string;
}

/**
 * Перенести партии всей пачки сразу — то, ради чего §17 и затевался.
 *
 * `transferTokens` стоит четырёх обращений к базе на одну сделку: выбрать
 * партии, пометить их, уменьшить баланс продавца, увеличить баланс
 * покупателя. На сотне сделок это четыреста обращений. Здесь партии **всех**
 * продавцов пачки читаются одним запросом, раскладываются по сделкам в памяти
 * тем же правилом FIFO (сначала старший интервал — чтобы партия, привязанная к
 * интервалу, не лежала в кошельке вечно), и записываются тремя запросами на
 * всю пачку. Чтение по кошельку было последним местом §17, где число обращений
 * росло вместе с числом участников.
 *
 * Правило дробления то же, что у `splitToken`: отрезанная часть уходит
 * покупателю со ссылкой на родителя, остаток остаётся у продавца, а
 * опустевшая партия гасится, чтобы в реестре не было партии на ноль кВт·ч.
 *
 * Баланс кошелька здесь не пишется: функция возвращает разницу по кошелькам,
 * и расчёт сводит её с деньгами и удержаниями в один оператор на всю пачку.
 */
async function moveTokensBatch(
  tx: Prisma.TransactionClient,
  moves: TokenMove[],
): Promise<Map<string, number>> {
  const kwhDelta = new Map<string, number>();
  if (moves.length === 0) return kwhDelta;

  const sellers = [...new Set(moves.map((move) => move.sellerWalletId))];
  const inventory = new Map<string, { id: string; left: number; row: TokenRow }[]>();
  for (const walletId of sellers) inventory.set(walletId, []);
  // Один запрос на пачку. Сортировка по кошельку только собирает строки
  // группами; порядок внутри группы — тот же FIFO, что и прежде.
  const rows = await tx.energyToken.findMany({
    where: { ownerWalletId: { in: sellers }, status: { in: SPENDABLE_STATUSES } },
    orderBy: [{ ownerWalletId: "asc" }, { intervalStart: "asc" }, { mintedAt: "asc" }],
  });
  for (const row of rows) {
    if (row.ownerWalletId == null) continue;
    inventory.get(row.ownerWalletId)?.push({ id: row.id, left: num(row.amountKwh), row });
  }

  const whole: { tokenId: string; buyerWalletId: string; tradeId: string }[] = [];
  const children: Prisma.EnergyTokenCreateManyInput[] = [];
  const parentLeft = new Map<string, number>();

  const shift = (walletId: string, by: number) =>
    kwhDelta.set(walletId, roundKwh((kwhDelta.get(walletId) ?? 0) + by));

  for (const move of moves) {
    if (move.sellerWalletId === move.buyerWalletId) {
      throw new RangeError("Cannot transfer tokens to the same wallet");
    }
    let left = roundKwh(move.amountKwh);
    if (!(left > 0)) continue;

    const batches = inventory.get(move.sellerWalletId) ?? [];
    for (const batch of batches) {
      if (isKwhDust(left)) break;
      if (isKwhDust(batch.left)) continue;

      if (batch.left <= left + Number.EPSILON) {
        whole.push({ tokenId: batch.id, buyerWalletId: move.buyerWalletId, tradeId: move.tradeId });
        left = roundKwh(left - batch.left);
        batch.left = 0;
        parentLeft.delete(batch.id);
      } else {
        children.push({
          id: crypto.randomUUID(),
          assetId: batch.row.assetId,
          zoneId: batch.row.zoneId,
          intervalStart: batch.row.intervalStart,
          amountKwh: new Prisma.Decimal(left),
          parentId: batch.id,
          ownerWalletId: move.buyerWalletId,
          goCertificateRef: batch.row.goCertificateRef,
          status: EnergyTokenStatus.SOLD,
          storedInAssetId: batch.row.storedInAssetId,
          soldTradeId: move.tradeId,
        });
        batch.left = roundKwh(batch.left - left);
        parentLeft.set(batch.id, batch.left);
        left = 0;
      }
    }
    if (!isKwhDust(left)) {
      throw new InsufficientTokensError(move.sellerWalletId, move.amountKwh, move.amountKwh - left);
    }
    shift(move.sellerWalletId, -move.amountKwh);
    shift(move.buyerWalletId, move.amountKwh);
  }

  if (whole.length > 0) {
    const values = Prisma.join(
      whole.map((row) => Prisma.sql`(${row.tokenId}, ${row.buyerWalletId}, ${row.tradeId})`),
    );
    await tx.$executeRaw`
      UPDATE "EnergyToken" AS t
      SET "ownerWalletId" = v.owner,
          "soldTradeId" = v.trade,
          status = 'SOLD'::"EnergyTokenStatus"
      FROM (VALUES ${values}) AS v(id, owner, trade)
      WHERE t.id = v.id
    `;
  }

  if (children.length > 0) await tx.energyToken.createMany({ data: children });

  if (parentLeft.size > 0) {
    const values = Prisma.join(
      [...parentLeft.entries()].map(
        ([id, left]) => Prisma.sql`(${id}, ${new Prisma.Decimal(left)}::numeric)`,
      ),
    );
    await tx.$executeRaw`
      UPDATE "EnergyToken" AS t
      SET "amountKwh" = v.amount
      FROM (VALUES ${values}) AS v(id, amount)
      WHERE t.id = v.id
    `;
  }

  return kwhDelta;
}

/**
 * Применить пачку. Одна транзакция; повторный вызов с той же пачкой ничего не
 * удваивает: уже закрытые номера журнала отбрасываются в начале, а строки
 * заявок пишутся с `skipDuplicates`.
 */
export async function settleBatch(pending: Pending[]): Promise<SettleBatchResult> {
  const orders = pending.filter((p): p is PendingOrder => p.kind === "order");
  const fills = pending.filter((p): p is PendingFill => p.kind === "fill");
  if (orders.length === 0 && fills.length === 0) {
    return { orders: 0, trades: 0, kwh: 0, seqs: [], skipped: 0 };
  }

  const zoneId = (orders[0] ?? fills[0]).zoneId;
  const allSeqs = [...new Set([...orders, ...fills].map((p) => p.seq))];

  // Что уже закрыто прошлым заходом — повторять нельзя.
  const settled = await prisma.orderIntake.findMany({
    where: { zoneId, seq: { in: allSeqs }, settledAt: { not: null } },
    select: { seq: true },
  });
  const done = new Set(settled.map((row) => row.seq));
  const freshOrders = orders.filter((o) => !done.has(o.seq));
  const freshFills = fills.filter((f) => !done.has(f.seq));
  if (freshOrders.length === 0 && freshFills.length === 0) {
    return { orders: 0, trades: 0, kwh: 0, seqs: [], skipped: pending.length };
  }

  const now = new Date();
  const zone = await prisma.gridZone.findUniqueOrThrow({ where: { id: zoneId } });

  // Мейкеры, которых нет в этой же пачке, читаются из базы — одним запросом.
  const inBatch = new Map(freshOrders.map((o) => [o.orderId, o]));
  const unknown = [
    ...new Set(freshFills.map((f) => f.makerOrderId).filter((id) => !inBatch.has(id))),
  ];
  const fromDb = unknown.length
    ? await prisma.order.findMany({
        where: { id: { in: unknown } },
        select: { id: true, walletId: true, side: true, reservedFiat: true },
      })
    : [];
  const makers = new Map<string, MakerInfo>();
  for (const row of fromDb) {
    makers.set(row.id, {
      id: row.id,
      walletId: row.walletId,
      side: row.side,
      reservedFiat: num(row.reservedFiat),
    });
  }
  for (const order of freshOrders) {
    makers.set(order.orderId, {
      id: order.orderId,
      walletId: order.walletId,
      side: order.side as OrderSide,
      reservedFiat: order.reservedFiat,
    });
  }

  const feePct = DEFAULT_FEE_RATES.tradeFeePct;

  return prisma.$transaction(
    async (tx) => {
      // 1. Заявки — одним обращением.
      if (freshOrders.length > 0) {
        await tx.order.createMany({
          skipDuplicates: true,
          data: freshOrders.map((order) => ({
            id: order.orderId,
            walletId: order.walletId,
            zoneId: order.zoneId,
            side: order.side as OrderSide,
            type: order.type === "MARKET" ? "MARKET" : "LIMIT",
            intervalStart: order.intervalStart,
            amountKwh: new Prisma.Decimal(order.amountKwh),
            filledKwh: new Prisma.Decimal(order.filledKwh),
            limitPrice: order.limitPrice != null ? new Prisma.Decimal(order.limitPrice) : null,
            avgPrice: order.avgPrice != null ? new Prisma.Decimal(order.avgPrice) : null,
            status: order.status,
            reservedFiat: new Prisma.Decimal(order.reservedFiat),
            idempotencyKey: order.idempotencyKey,
          })),
        });
      }

      // 2. Деньги и остатки копятся в памяти, пишутся сводно.
      //
      // Удержание под стоящую заявку покупателя — такая же часть расчёта, как
      // сделка: без него кошелёк показывал бы свободными деньги, уже обещанные
      // книге, и вторая заявка прошла бы по ним второй раз.
      const fiatDelta = new Map<string, number>();
      const reservedDelta = new Map<string, number>();
      const heldDelta = new Map<string, number>();
      const makerFilled = new Map<string, number>();
      const orderReservedDelta = new Map<string, number>();
      const tradeRows: Prisma.TradeCreateManyInput[] = [];
      const moves: TokenMove[] = [];
      const auditRows: Parameters<typeof writeAuditMany>[1] = [];
      const receiptSeeds: {
        tradeId: string;
        amountKwh: number;
        price: number;
        value: number;
        buyerFee: number;
        sellerFee: number;
      }[] = [];
      const bump = (map: Map<string, number>, key: string, by: number) =>
        map.set(key, roundMoney((map.get(key) ?? 0) + by));
      const bumpKwh = (map: Map<string, number>, key: string, by: number) =>
        map.set(key, roundKwh((map.get(key) ?? 0) + by));

      let movedKwh = 0;

      // Удержания, взятые при приёме, снимаются здесь — той же транзакцией,
      // что двигает партии и деньги. Остаётся стоять ровно то, что обещано
      // остатку заявки в книге; потраченное и лишнее возвращается.
      //
      // Порядок важен: удержание тайкера снимается строкой заявки, удержание
      // мейкера — строкой сделки (ниже). Сделать и то, и другое по сделке
      // значило бы вернуть одно удержание дважды.
      for (const order of freshOrders) {
        const rests =
          order.type === "LIMIT" &&
          (order.status === OrderStatus.NEW || order.status === OrderStatus.PARTIALLY_FILLED);
        const keepFiat = rests ? order.reservedFiat : 0;
        const releaseFiat = roundMoney(order.heldFiat - keepFiat);
        if (releaseFiat > 0) bump(reservedDelta, order.walletId, -releaseFiat);

        const keepKwh = rests ? roundKwh(order.amountKwh - order.filledKwh) : 0;
        const releaseKwh = roundKwh(order.heldKwh - keepKwh);
        if (releaseKwh > 0) bumpKwh(heldDelta, order.walletId, -releaseKwh);
      }

      for (const fill of freshFills) {
        const maker = makers.get(fill.makerOrderId);
        if (!maker) continue;

        const takerIsBuyer = fill.takerSide === OrderSide.BUY;
        const buyerWalletId = takerIsBuyer ? fill.takerWalletId : maker.walletId;
        const sellerWalletId = takerIsBuyer ? maker.walletId : fill.takerWalletId;
        const buyOrderId = takerIsBuyer ? fill.takerOrderId : maker.id;
        const sellOrderId = takerIsBuyer ? maker.id : fill.takerOrderId;

        const value = notionalOf(fill.amountKwh, fill.price);
        const { buyerFee, sellerFee } = splitTradeFees(value, feePct, feePct);
        const tradeId = crypto.randomUUID();

        // Партии переносятся не здесь, а одной пачкой после создания сделок:
        // по сделке у партии проставляется `soldTradeId`, а внешний ключ не
        // даст сослаться на сделку, которой ещё нет. Связь «кВт·ч → сделка →
        // объект» (§30) от этого не теряется — она и есть смысл переноса.
        moves.push({ sellerWalletId, buyerWalletId, amountKwh: fill.amountKwh, tradeId });

        // Стоявшая заявка покупателя платит из своего удержания.
        const buyerDebit = roundMoney(value + buyerFee);
        if (!takerIsBuyer) {
          const left = roundMoney(maker.reservedFiat - (orderReservedDelta.get(maker.id) ?? 0));
          const release = Math.min(Math.max(0, left), buyerDebit);
          if (release > 0) {
            bump(reservedDelta, buyerWalletId, -release);
            bump(orderReservedDelta, maker.id, release);
          }
        }
        bump(fiatDelta, buyerWalletId, -buyerDebit);
        bump(fiatDelta, sellerWalletId, roundMoney(value - sellerFee));

        // Продавец-мейкер держал под свою стоящую заявку её остаток: что
        // ушло сделкой, то перестаёт быть обещанным.
        if (maker.side === OrderSide.SELL) {
          bumpKwh(heldDelta, maker.walletId, -fill.amountKwh);
        }

        makerFilled.set(maker.id, roundKwh((makerFilled.get(maker.id) ?? 0) + fill.amountKwh));
        movedKwh = roundKwh(movedKwh + fill.amountKwh);

        tradeRows.push({
          id: tradeId,
          zoneId,
          buyOrderId,
          sellOrderId,
          amountKwh: new Prisma.Decimal(fill.amountKwh),
          price: new Prisma.Decimal(fill.price),
          buyerFee: new Prisma.Decimal(buyerFee),
          sellerFee: new Prisma.Decimal(sellerFee),
        });
        receiptSeeds.push({
          tradeId,
          amountKwh: fill.amountKwh,
          price: fill.price,
          value,
          buyerFee,
          sellerFee,
        });
        auditRows.push({
          actor: "system",
          entity: "Trade",
          entityId: tradeId,
          action: "trade.settled",
          after: {
            amountKwh: fill.amountKwh,
            price: fill.price,
            buyOrderId,
            sellOrderId,
            buyerFee,
            sellerFee,
            batched: true,
          },
        });
      }

      // 3. Сделки, чеки и журнал — по одному обращению на вид.
      if (tradeRows.length > 0) await tx.trade.createMany({ data: tradeRows });
      const kwhDelta = await moveTokensBatch(tx, moves);

      const numbers = await receiptNumbers(tx, receiptSeeds.length, now);
      if (receiptSeeds.length > 0) {
        await tx.receipt.createMany({
          data: receiptSeeds.map((seed, i) => ({
            number: numbers[i],
            verifyCode: newVerifyCode(),
            tradeId: seed.tradeId,
            burnedTokenIds: [],
            totalKwh: new Prisma.Decimal(seed.amountKwh),
            totalFiat: new Prisma.Decimal(roundMoney(seed.value + seed.buyerFee)),
            currency: zone.currency,
            breakdown: {
              kind: "trade",
              amountKwh: seed.amountKwh,
              price: seed.price,
              notional: seed.value,
              buyerFee: seed.buyerFee,
              sellerFee: seed.sellerFee,
              zone: zone.code,
            } as Prisma.InputJsonValue,
          })),
        });
      }

      // 4. Кошельки: одно обновление на всю пачку, сколько бы кошельков в ней
      // ни было. Деньги, оба удержания и баланс кВт·ч правятся вместе — иначе
      // каждый участник пачки стоил бы отдельного круга до Postgres, и расчёт
      // упирался бы не в запись, а в дорогу (§17).
      const walletRows = [
        ...new Set([
          ...fiatDelta.keys(),
          ...reservedDelta.keys(),
          ...heldDelta.keys(),
          ...kwhDelta.keys(),
        ]),
      ]
        // Порядок замков в одном операторе Postgres не обещает, но
        // детерминированный вход дешевле случайного обхода множества.
        .sort()
        .map((walletId) => ({
          walletId,
          fiat: fiatDelta.get(walletId) ?? 0,
          reserved: reservedDelta.get(walletId) ?? 0,
          held: heldDelta.get(walletId) ?? 0,
          kwh: kwhDelta.get(walletId) ?? 0,
        }))
        .filter((row) => row.fiat !== 0 || row.reserved !== 0 || row.held !== 0 || row.kwh !== 0);

      if (walletRows.length > 0) {
        const values = Prisma.join(
          walletRows.map(
            (row) => Prisma.sql`(${row.walletId},
              ${new Prisma.Decimal(row.fiat)}::numeric,
              ${new Prisma.Decimal(row.reserved)}::numeric,
              ${new Prisma.Decimal(row.held)}::numeric,
              ${new Prisma.Decimal(row.kwh)}::numeric)`,
          ),
        );
        // Удержания через `GREATEST`: лишний возврат — это ноль, а не долг.
        // У денег и у баланса кВт·ч зажима нет нарочно: минус там означал бы
        // ошибку счёта, и прятать её нельзя.
        await tx.$executeRaw`
          UPDATE "Wallet" AS w
          SET "fiatBalance" = w."fiatBalance" + v.fiat,
              "reservedFiat" = GREATEST(w."reservedFiat" + v.reserved, 0),
              "heldKwh" = GREATEST(w."heldKwh" + v.held, 0),
              "kwhBalance" = w."kwhBalance" + v.kwh,
              "updatedAt" = NOW()
          FROM (VALUES ${values}) AS v(id, fiat, reserved, held, kwh)
          WHERE w.id = v.id
        `;
      }

      // 5. Остатки мейкеров — одним запросом на всю пачку.
      if (makerFilled.size > 0) {
        const values = Prisma.join(
          [...makerFilled.entries()].map(
            ([id, kwh]) =>
              Prisma.sql`(${id}, ${new Prisma.Decimal(kwh)}::numeric, ${new Prisma.Decimal(orderReservedDelta.get(id) ?? 0)}::numeric)`,
          ),
        );
        await tx.$executeRaw`
          UPDATE "Order" AS o
          SET "filledKwh" = o."filledKwh" + v.filled,
              "reservedFiat" = GREATEST(o."reservedFiat" - v.released, 0),
              "status" = CASE
                WHEN o."amountKwh" - (o."filledKwh" + v.filled) < 0.0005 THEN 'FILLED'::"OrderStatus"
                ELSE 'PARTIALLY_FILLED'::"OrderStatus"
              END,
              "updatedAt" = NOW()
          FROM (VALUES ${values}) AS v(id, filled, released)
          WHERE o.id = v.id
        `;
      }

      await writeAuditMany(tx, auditRows);

      // 6. Журнал приёма: эти номера закрыты.
      const closed = [...new Set([...freshOrders, ...freshFills].map((p) => p.seq))];
      await tx.orderIntake.updateMany({
        where: { zoneId, seq: { in: closed } },
        data: { settledAt: now },
      });

      return {
        orders: freshOrders.length,
        trades: tradeRows.length,
        kwh: isKwhDust(movedKwh) ? 0 : movedKwh,
        seqs: closed,
        skipped: pending.length - freshOrders.length - freshFills.length,
      } satisfies SettleBatchResult;
    },
    { timeout: 120_000 },
  );
}

/** Статусы, в которых заявка считается закрытой — для сверки с книгой. */
export const CLOSED_STATUSES: OrderStatus[] = [
  OrderStatus.FILLED,
  OrderStatus.CANCELLED,
  OrderStatus.EXPIRED,
  OrderStatus.REJECTED,
];
