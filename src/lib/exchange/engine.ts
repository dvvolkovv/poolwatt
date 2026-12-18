// Матчер одной зоны — §17. Один писатель, книга в памяти, журнал на диске.
//
// Разделение жизни заявки на две половины (см.
// `docs/superpowers/specs/2026-12-18-matching-throughput-design.md`): здесь
// живёт первая — приём и матчинг. Заявка проверяется по резервам, которые
// матчер держит у себя, матчится в памяти и записывается в журнал пачкой;
// сделки копятся и отдаются расчёту (`drain`), который кладёт их в Postgres
// пачками. Клиент получает ответ сразу после записи журнала.
//
// **Почему резервы здесь, а не в базе.** Как только матчинг ушёл из
// транзакции, проверки «продавец держит эти кВт·ч» и «покупателю хватает
// денег» перестали быть атомарными с расчётом. Значит их владелец — матчер:
// он один считает свободные кВт·ч и свободные деньги и один их меняет. Отсюда
// же главное ограничение: **пока гейт `matchingEngineOn` закрыт, остальные
// пути (зарядка, перевод, лот хранилища) тратят те же кВт·ч мимо матчера.**
// Открывать гейт, не переведя их на эти же резервы, нельзя — биржа продаст то,
// чего уже нет. Это записано и в спецификации, и в реестре.

import { randomUUID } from "node:crypto";

import { OrderSide, OrderStatus, OrderType } from "@prisma/client";

import { corridorRejectReason } from "./corridor";
import { zoneCorridor } from "./zone-service";
import { num } from "./decimal";
import { DEFAULT_FEE_RATES, tradeFee } from "./fees";
import { OrderBook } from "./book";
import { IntakeJournal, nextSeq, type IntakeEntry } from "./intake";
import type { Fill, MatchResult, Side } from "./matching";
import {
  isKwhDust,
  notional as notionalOf,
  roundKwh,
  roundMoney,
  roundPrice,
} from "./precision";
import { prisma } from "@/lib/prisma";
import { SPENDABLE_STATUSES } from "./token-registry";

export interface AcceptInput {
  userId: string;
  walletId: string;
  side: Side;
  type: "MARKET" | "LIMIT";
  amountKwh: number;
  limitPrice: number | null;
  intervalStart: Date | null;
  idempotencyKey: string | null;
}

export interface AcceptResult {
  orderId: string;
  /** Номер в журнале приёма. `null` — заявка отклонена и в журнал не пошла. */
  seq: number | null;
  status: OrderStatus;
  filledKwh: number;
  remainingKwh: number;
  avgPrice: number | null;
  notional: number;
  fills: Fill[];
  rejectReason: string | null;
  replay: boolean;
}

/** Что расчёт должен положить в базу. */
export interface PendingOrder {
  kind: "order";
  orderId: string;
  seq: number;
  zoneId: string;
  walletId: string;
  userId: string;
  side: Side;
  type: "MARKET" | "LIMIT";
  intervalStart: Date | null;
  amountKwh: number;
  limitPrice: number | null;
  filledKwh: number;
  avgPrice: number | null;
  status: OrderStatus;
  reservedFiat: number;
  idempotencyKey: string | null;
}

export interface PendingFill {
  kind: "fill";
  seq: number;
  zoneId: string;
  takerOrderId: string;
  takerWalletId: string;
  takerSide: Side;
  makerOrderId: string;
  amountKwh: number;
  price: number;
}

export type Pending = PendingOrder | PendingFill;

interface Reserve {
  /** Свободные кВт·ч: партии минус обещанное стоящими заявками и сделками. */
  kwh: number;
  /** Свободные деньги: баланс минус удержанное. */
  fiat: number;
}

interface Resting {
  orderId: string;
  walletId: string;
  side: Side;
  /** Сколько кВт·ч ещё обещано этой заявкой (для продажи). */
  kwhHeld: number;
  /** Сколько денег ещё удержано этой заявкой (для покупки). */
  fiatHeld: number;
}

export class ZoneEngine {
  private readonly reserves = new Map<string, Reserve>();
  private readonly resting = new Map<string, Resting>();
  private readonly byKey = new Map<string, AcceptResult>();
  private pending: Pending[] = [];
  /** Журнал не принял — дальше работать нельзя, нужен перезапуск. */
  private faulted = false;

  private constructor(
    readonly zoneId: string,
    readonly book: OrderBook,
    private readonly journal: IntakeJournal,
    private readonly zone: {
      spotPrice: number | null;
      corridorPct: number | null;
      currency: string;
    },
  ) {}

  /** Поднять матчер зоны: книга из базы, номер — с последнего в журнале. */
  static async boot(zoneId: string): Promise<ZoneEngine> {
    const zone = await prisma.gridZone.findUniqueOrThrow({ where: { id: zoneId } });
    const corridor = zoneCorridor(zone);

    const open = await prisma.order.findMany({
      where: {
        zoneId,
        type: OrderType.LIMIT,
        status: { in: [OrderStatus.NEW, OrderStatus.PARTIALLY_FILLED] },
        limitPrice: { not: null },
      },
      orderBy: { createdAt: "asc" },
      select: {
        id: true,
        side: true,
        limitPrice: true,
        amountKwh: true,
        filledKwh: true,
        createdAt: true,
        walletId: true,
        reservedFiat: true,
      },
    });

    const book = new OrderBook();
    const engine = new ZoneEngine(
      zoneId,
      book,
      new IntakeJournal(zoneId, { startSeq: await nextSeq(zoneId) }),
      {
        spotPrice: corridor.spotPrice,
        corridorPct: corridor.corridorPct,
        currency: zone.currency,
      },
    );

    for (const row of open) {
      const remaining = roundKwh(num(row.amountKwh) - num(row.filledKwh));
      if (isKwhDust(remaining)) continue;
      book.insert({
        id: row.id,
        side: row.side as Side,
        limitPrice: num(row.limitPrice!),
        remainingKwh: remaining,
        createdAt: row.createdAt.getTime(),
        walletId: row.walletId,
      });
      // Резервы уже учтены в базе: у кошелька стоит `reservedFiat`, а партии
      // продавца лежат целыми. Матчер запоминает, кто что держит, чтобы при
      // снятии вернуть ровно столько же.
      engine.resting.set(row.id, {
        orderId: row.id,
        walletId: row.walletId,
        side: row.side as Side,
        kwhHeld: row.side === OrderSide.SELL ? remaining : 0,
        fiatHeld: row.side === OrderSide.BUY ? num(row.reservedFiat) : 0,
      });
    }

    return engine;
  }

  /** Свободные кВт·ч кошелька по мнению матчера. */
  availableKwh(walletId: string): number {
    return this.reserves.get(walletId)?.kwh ?? 0;
  }

  /** Свободные деньги кошелька по мнению матчера. */
  availableFiat(walletId: string): number {
    return this.reserves.get(walletId)?.fiat ?? 0;
  }

  /** Прочитать кошелёк из базы один раз и дальше считать самому. */
  private async reserveFor(walletId: string): Promise<Reserve> {
    const known = this.reserves.get(walletId);
    if (known) return known;

    const wallet = await prisma.wallet.findUniqueOrThrow({ where: { id: walletId } });
    const batches = await prisma.energyToken.aggregate({
      where: { ownerWalletId: walletId, status: { in: SPENDABLE_STATUSES } },
      _sum: { amountKwh: true },
    });
    const kwh = roundKwh(num(batches._sum.amountKwh ?? 0));
    const fiat = roundMoney(num(wallet.fiatBalance) - num(wallet.reservedFiat));

    // Заявки этого кошелька, поднятые из базы, уже обещали часть запаса.
    let heldKwh = 0;
    for (const row of this.resting.values()) {
      if (row.walletId === walletId) heldKwh = roundKwh(heldKwh + row.kwhHeld);
    }

    const reserve: Reserve = { kwh: Math.max(0, roundKwh(kwh - heldKwh)), fiat };
    this.reserves.set(walletId, reserve);
    return reserve;
  }

  private rejected(orderId: string, input: AcceptInput, reason: string): AcceptResult {
    return {
      orderId,
      seq: null,
      status: OrderStatus.REJECTED,
      filledKwh: 0,
      remainingKwh: roundKwh(input.amountKwh),
      avgPrice: null,
      notional: 0,
      fills: [],
      rejectReason: reason,
      replay: false,
    };
  }

  /**
   * Принять заявку: проверка, матчинг в памяти, запись в журнал. Ответ
   * возвращается после того, как пачка журнала легла в базу — раньше говорить
   * «принято» нельзя.
   */
  async accept(input: AcceptInput): Promise<AcceptResult> {
    if (this.faulted) throw new Error("Matching engine is faulted: restart it from the database");
    const amountKwh = roundKwh(input.amountKwh);
    const orderId = randomUUID();

    if (!(amountKwh > 0)) return this.rejected(orderId, input, "Amount must be positive");
    if (input.type === "LIMIT" && input.limitPrice == null) {
      return this.rejected(orderId, input, "A limit order requires a limit price");
    }
    const limitPrice = input.limitPrice != null ? roundPrice(input.limitPrice) : null;
    if (limitPrice != null && !(limitPrice > 0)) {
      return this.rejected(orderId, input, "Limit price must be positive");
    }

    if (input.idempotencyKey) {
      const seen = this.byKey.get(input.idempotencyKey);
      if (seen) return { ...seen, replay: true };
    }

    const corridor = { spotPrice: this.zone.spotPrice, corridorPct: this.zone.corridorPct };
    if (limitPrice != null) {
      const reason = corridorRejectReason(limitPrice, corridor);
      if (reason) return this.rejected(orderId, input, reason);
    }

    const reserve = await this.reserveFor(input.walletId);
    const feePct = DEFAULT_FEE_RATES.tradeFeePct;

    if (input.side === OrderSide.SELL && reserve.kwh + 0.0005 < amountKwh) {
      return this.rejected(
        orderId,
        input,
        `Wallet holds ${reserve.kwh} kWh free, cannot sell ${amountKwh} kWh`,
      );
    }

    // Примерка: сколько это будет стоить, если исполнить. Книгу она не трогает,
    // поэтому отказ по деньгам ничего не съедает.
    const taker = {
      id: orderId,
      side: input.side,
      type: input.type,
      limitPrice,
      amountKwh,
      walletId: input.walletId,
    };
    const dry: MatchResult = this.book.match(taker, corridor, { commit: false });

    let restingFiat = 0;
    if (input.side === OrderSide.BUY) {
      const restingKwh = roundKwh(amountKwh - dry.filledKwh);
      const restingCost =
        input.type === "LIMIT" && limitPrice != null ? notionalOf(restingKwh, limitPrice) : 0;
      restingFiat = roundMoney(restingCost + tradeFee(restingCost, feePct));
      const needed = roundMoney(dry.notional + tradeFee(dry.notional, feePct) + restingFiat);
      if (needed > reserve.fiat) {
        return this.rejected(
          orderId,
          input,
          `Insufficient funds: ${needed} ${this.zone.currency} needed, ${reserve.fiat} available`,
        );
      }
    }

    const match = this.book.match(taker, corridor);
    const filledKwh = match.filledKwh;
    const remainingKwh = roundKwh(amountKwh - filledKwh);

    let status: OrderStatus;
    if (isKwhDust(remainingKwh)) {
      status = OrderStatus.FILLED;
    } else if (input.type === "MARKET") {
      // §6: рыночная заявка не стоит в книге — неисполненная часть истекает.
      status = filledKwh > 0 ? OrderStatus.PARTIALLY_FILLED : OrderStatus.EXPIRED;
    } else {
      status = filledKwh > 0 ? OrderStatus.PARTIALLY_FILLED : OrderStatus.NEW;
    }
    if (status !== OrderStatus.PARTIALLY_FILLED && status !== OrderStatus.NEW) restingFiat = 0;

    const entry: IntakeEntry = {
      side: input.side,
      type: input.type,
      amountKwh,
      limitPrice,
      walletId: input.walletId,
      userId: input.userId,
      intervalStart: input.intervalStart ? input.intervalStart.toISOString() : null,
      idempotencyKey: input.idempotencyKey,
    };
    // Номер берётся сразу, а запись ждёт в конце: всё, что меняет книгу и
    // резервы, обязано произойти **одним синхронным куском**. Иначе вторая
    // заявка, пришедшая пока первая ждёт диск, увидит нетронутые резервы и
    // продаст те же кВт·ч второй раз — ровно та ошибка, которую нагрузочный
    // тест нашёл на старом пути в ноябре.
    const { seq, written } = this.journal.enqueue(entry);

    if (input.side === OrderSide.SELL) {
      reserve.kwh = roundKwh(reserve.kwh - amountKwh);
    } else {
      reserve.fiat = roundMoney(
        reserve.fiat - match.notional - tradeFee(match.notional, feePct) - restingFiat,
      );
    }

    // Мейкеры: исполненное перестаёт быть обещанным. Баланс у них уменьшится
    // расчётом, поэтому свободных кВт·ч и денег от этого не прибавляется.
    for (const fill of match.fills) {
      const maker = this.resting.get(fill.makerOrderId);
      if (!maker) continue;
      if (maker.side === OrderSide.SELL) {
        maker.kwhHeld = roundKwh(maker.kwhHeld - fill.amountKwh);
      } else {
        const spent = roundMoney(
          notionalOf(fill.amountKwh, fill.price) +
            tradeFee(notionalOf(fill.amountKwh, fill.price), feePct),
        );
        maker.fiatHeld = roundMoney(Math.max(0, maker.fiatHeld - spent));
      }
      if (this.book.get(fill.makerOrderId) === undefined) this.resting.delete(fill.makerOrderId);
    }

    if (status === OrderStatus.NEW || status === OrderStatus.PARTIALLY_FILLED) {
      this.book.insert({
        id: orderId,
        side: input.side,
        limitPrice: limitPrice!,
        remainingKwh,
        createdAt: Date.now(),
        walletId: input.walletId,
      });
      this.resting.set(orderId, {
        orderId,
        walletId: input.walletId,
        side: input.side,
        kwhHeld: input.side === OrderSide.SELL ? remainingKwh : 0,
        fiatHeld: restingFiat,
      });
    }

    this.pending.push({
      kind: "order",
      orderId,
      seq,
      zoneId: this.zoneId,
      walletId: input.walletId,
      userId: input.userId,
      side: input.side,
      type: input.type,
      intervalStart: input.intervalStart,
      amountKwh,
      limitPrice,
      filledKwh,
      avgPrice: match.avgPrice,
      status,
      reservedFiat: restingFiat,
      idempotencyKey: input.idempotencyKey,
    });
    for (const fill of match.fills) {
      this.pending.push({
        kind: "fill",
        seq,
        zoneId: this.zoneId,
        takerOrderId: orderId,
        takerWalletId: input.walletId,
        takerSide: input.side,
        makerOrderId: fill.makerOrderId,
        amountKwh: fill.amountKwh,
        price: fill.price,
      });
    }

    // Журнал ждём последним. Если он не принял — матчер объявляет себя
    // сломанным и больше не работает: в памяти уже случились сделки, которых
    // нет в журнале, и делать вид, что всё в порядке, нельзя. Правильное
    // лечение — перезапуск с подъёмом из базы, где состояние достоверно.
    try {
      await written;
    } catch (err) {
      this.faulted = true;
      throw err;
    }

    const result: AcceptResult = {
      orderId,
      seq,
      status,
      filledKwh,
      remainingKwh: isKwhDust(remainingKwh) ? 0 : remainingKwh,
      avgPrice: match.avgPrice,
      notional: match.notional,
      fills: match.fills,
      rejectReason: null,
      replay: false,
    };
    if (input.idempotencyKey) this.byKey.set(input.idempotencyKey, result);
    return result;
  }

  /** Снять свою стоящую заявку и вернуть всё, что она держала. */
  cancel(orderId: string, walletId: string): boolean {
    const held = this.resting.get(orderId);
    if (!held || held.walletId !== walletId) return false;
    if (!this.book.cancel(orderId)) return false;

    const reserve = this.reserves.get(walletId);
    if (reserve) {
      reserve.kwh = roundKwh(reserve.kwh + held.kwhHeld);
      reserve.fiat = roundMoney(reserve.fiat + held.fiatHeld);
    }
    this.resting.delete(orderId);
    return true;
  }

  /** Отдать расчёту всё, что накопилось, и очистить очередь. */
  drain(): Pending[] {
    const out = this.pending;
    this.pending = [];
    return out;
  }

  async close(): Promise<void> {
    await this.journal.close();
  }
}
