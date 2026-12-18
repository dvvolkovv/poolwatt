// Матчер одной зоны — §17. Один писатель, книга в памяти, журнал на диске.
//
// Разделение жизни заявки на две половины (см.
// `docs/superpowers/specs/2026-12-18-matching-throughput-design.md`): здесь
// живёт первая — приём и матчинг. Заявка проверяется по резервам, которые
// матчер держит у себя, матчится в памяти и записывается в журнал пачкой;
// сделки копятся и отдаются расчёту (`drain`), который кладёт их в Postgres
// пачками. Клиент получает ответ сразу после записи журнала.
//
// **Резервы матчер не держит у себя — он берёт удержание в строке кошелька**
// (`wallet-holds.ts`, замысел `2026-12-18-wallet-holds-design.md`). Как только
// матчинг ушёл из транзакции, проверки «продавец держит эти кВт·ч» и
// «покупателю хватает денег» перестали быть атомарными с расчётом, а ответ
// клиенту выдаётся до расчёта. Поэтому проверка обязана быть не мнением, а
// удержанием, которое видит и уважает каждый другой путь расхода — зарядка,
// перевод другу, поставка по лоту, подарок, уход к агрегатору. Своего мнения
// о свободном запасе у матчера нет вовсе: есть `kwhBalance − heldKwh` и
// `fiatBalance − reservedFiat` в базе.
//
// Отсюда порядок приёма: **все ожидания стоят до синхронного куска**.
// Удержание — единственное ожидание; матчинг, номер журнала, правка книги и
// очередь расчёту идут подряд без единого `await`, иначе вторая заявка,
// пришедшая пока первая ждёт, увидит нетронутую книгу.

import { randomUUID } from "node:crypto";

import { OrderSide, OrderStatus, OrderType, type Prisma } from "@prisma/client";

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
import { writeAudit } from "./audit";
import {
  freeFiat,
  freeKwh,
  holdFiat,
  holdKwh,
  lockWallets,
  releaseFiat,
  releaseKwh,
} from "./wallet-holds";

/** Та же причина, что у прежнего пути: продавец больше не держит предложенное. */
const SELLER_SHORT = "Seller no longer holds the offered kWh";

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
  /** Сколько денег удержано при приёме: расчёт вернёт разницу с `reservedFiat`. */
  heldFiat: number;
  /** Сколько кВт·ч удержано при приёме: расчёт вернёт всё, что не осталось стоять. */
  heldKwh: number;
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

interface Resting {
  orderId: string;
  walletId: string;
  side: Side;
  /** Сколько кВт·ч ещё обещано этой заявкой (для продажи). */
  kwhHeld: number;
  /** Сколько денег ещё удержано этой заявкой (для покупки). */
  fiatHeld: number;
}

interface OpenRow {
  id: string;
  side: string;
  amountKwh: Prisma.Decimal;
  filledKwh: Prisma.Decimal;
  walletId: string;
  createdAt: Date;
}

/**
 * Выставить удержания под книгу, которую матчер принимает при подъёме, и
 * назвать заявки, под которые кВт·ч уже нет.
 *
 * Зачем пересчёт, а не «добавить недостающее»: подъём — единственная точка,
 * где состояние книги достоверно, и он же точка перехода со старого пути,
 * который удержаний под стоящие продажи не создавал вовсе. Поэтому матчер
 * ставит `heldKwh` зоны равным сумме остатков принятых продаж, и этим заодно
 * убирает удержание, утёкшее после сбоя между удержанием и журналом.
 *
 * **Пересчёт верен ровно пока матчер — единственный, кто держит кВт·ч
 * надолго.** Остальные пути проверяют свободное внутри своей транзакции и
 * удержания за собой не оставляют (`takeExactly`). Появится путь, который
 * держит кВт·ч между транзакциями, — пересчёт обязан считать и его;
 * сторож `wallet-holds-guard.test.ts` не даст такому пути появиться молча.
 *
 * Правило отбора — «цена — время» наоборот: кто встал раньше, тот и держит.
 */
async function adoptHolds(zoneId: string, open: OpenRow[]): Promise<Set<string>> {
  const rejected = new Set<string>();
  const sells = open
    .filter((row) => row.side === OrderSide.SELL)
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const walletIds = [...new Set(sells.map((row) => row.walletId))];

  await prisma.$transaction(async (tx) => {
    await lockWallets(tx, walletIds);
    for (const walletId of walletIds) {
      const wallet = await tx.wallet.findUniqueOrThrow({ where: { id: walletId } });
      const balance = num(wallet.kwhBalance);
      let held = 0;
      for (const row of sells.filter((candidate) => candidate.walletId === walletId)) {
        const remaining = roundKwh(num(row.amountKwh) - num(row.filledKwh));
        if (isKwhDust(remaining)) continue;
        if (roundKwh(held + remaining) <= balance + 0.0005) {
          held = roundKwh(held + remaining);
        } else {
          rejected.add(row.id);
        }
      }
      await tx.wallet.update({ where: { id: walletId }, data: { heldKwh: held } });
    }

    // Кошельки зоны без стоящих продаж держать нечего.
    await tx.wallet.updateMany({
      where: { zoneId, id: { notIn: walletIds.length > 0 ? walletIds : [""] } },
      data: { heldKwh: 0 },
    });

    for (const id of rejected) {
      await tx.order.update({
        where: { id },
        data: { status: OrderStatus.REJECTED, rejectReason: SELLER_SHORT },
      });
      await writeAudit(tx, {
        actor: "system",
        entity: "Order",
        entityId: id,
        action: "order.rejected",
        after: { reason: "undeliverable", at: "engine.boot" },
      });
    }
  });

  return rejected;
}

/**
 * Во сколько раз больше нужного берётся удержание.
 *
 * Замер 18.12 на отдельной базе: удержание ровно на заявку — один `UPDATE` на
 * каждую, 1648 заявок в секунду вместо 8374, требование §17 (5000) не
 * выполняется. Удержание **блоком** превращает это в один `UPDATE` на два
 * десятка заявок: матчер держит в базе чуть больше, чем обещал, а
 * неиспользованный остаток возвращает той же пачкой, что и заявки, — то есть
 * через несколько миллисекунд. Две правды от этого не появляется: удержанное
 * удержано, и ни зарядка, ни перевод его не тронут.
 */
const LEASE_FACTOR = 20;

export class ZoneEngine {
  private readonly resting = new Map<string, Resting>();
  /** Удержано в базе, но ещё не обещано ни одной заявке. */
  private readonly lease = new Map<string, { kwh: number; fiat: number }>();
  /** Долив аренды, который уже идёт по этому кошельку. */
  private readonly toppingKwh = new Map<string, Promise<void>>();
  private readonly toppingFiat = new Map<string, Promise<void>>();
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

    // Удержания под принятую книгу (см. `adoptHolds`). Заявки, под которые
    // кВт·ч уже нет, в книгу не поднимаются.
    const rejected = await adoptHolds(zoneId, open);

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
      if (rejected.has(row.id)) continue;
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
      // Удержания уже стоят в базе: деньги покупателя в `reservedFiat`, кВт·ч
      // продавца в `heldKwh` (их только что выставил `adoptHolds`). Матчер
      // запоминает, кто что держит, чтобы при снятии вернуть ровно столько же.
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

  private leaseOf(walletId: string): { kwh: number; fiat: number } {
    const known = this.lease.get(walletId);
    if (known) return known;
    const fresh = { kwh: 0, fiat: 0 };
    this.lease.set(walletId, fresh);
    return fresh;
  }

  /**
   * Взять кВт·ч или деньги под заявку: из аренды, а не хватает — удержать
   * блоком.
   *
   * **Доливка одна на кошелёк.** Без этого сто одновременных заявок одного
   * продавца просят сто блоков сразу, а их в кошельке нет — и девять десятых
   * получают отказ при полном кошельке. Поэтому пока один долив идёт,
   * остальные ждут его и потом берут из общей аренды, не трогая базу вовсе:
   * под нагрузкой это и даёт один `UPDATE` на пачку заявок вместо одного на
   * каждую.
   */
  private async take(kind: "kwh" | "fiat", walletId: string, amount: number): Promise<boolean> {
    const lease = this.leaseOf(walletId);
    const grain = kind === "kwh" ? 0.0005 : 0.005;
    const round = kind === "kwh" ? roundKwh : roundMoney;
    const hold = kind === "kwh" ? holdKwh : holdFiat;
    const topping = kind === "kwh" ? this.toppingKwh : this.toppingFiat;

    for (;;) {
      if (lease[kind] + grain >= amount) {
        lease[kind] = Math.max(0, round(lease[kind] - amount));
        return true;
      }

      const inflight = topping.get(walletId);
      if (inflight) {
        await inflight;
        continue;
      }

      const before = lease[kind];
      const job = (async () => {
        const need = round(amount - lease[kind]);
        const block = round(need * LEASE_FACTOR);
        if (await hold(prisma, walletId, block)) {
          lease[kind] = round(lease[kind] + block);
        } else if (await hold(prisma, walletId, need)) {
          lease[kind] = round(lease[kind] + need);
        }
      })();
      topping.set(
        walletId,
        job.finally(() => topping.delete(walletId)),
      );
      await topping.get(walletId);
      // Долить не вышло — свободного в кошельке нет, и ждать нечего.
      if (lease[kind] <= before) return false;
    }
  }

  /**
   * Вернуть кошелькам неиспользованную аренду.
   *
   * Зовётся после `drain`, то есть раз на пачку, а не на заявку. Карта аренды
   * очищается синхронно, до первого ожидания: заявка, пришедшая следом,
   * доливает себе заново и чужой возврат не теряет.
   *
   * Прямо в базу, а не строкой в пачку: пачку расчёт вправе резать на куски, и
   * кусок без заявок он пропускает целиком — возврат бы в нём и потерялся, а
   * кВт·ч остались бы запертыми.
   */
  async releaseLease(): Promise<void> {
    const rows = [...this.lease.entries()];
    this.lease.clear();
    for (const [walletId, held] of rows) {
      if (held.kwh > 0) await releaseKwh(prisma, walletId, held.kwh);
      if (held.fiat > 0) await releaseFiat(prisma, walletId, held.fiat);
    }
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

    const feePct = DEFAULT_FEE_RATES.tradeFeePct;
    const taker = {
      id: orderId,
      side: input.side,
      type: input.type,
      limitPrice,
      amountKwh,
      walletId: input.walletId,
    };

    // ——— Единственное ожидание: удержание. Всё, что меняет книгу, идёт
    // после него и подряд, без `await`.
    let heldFiat = 0;
    let budget: number | undefined;
    if (input.side === OrderSide.SELL) {
      if (!(await this.take("kwh", input.walletId, amountKwh))) {
        const wallet = await prisma.wallet.findUniqueOrThrow({ where: { id: input.walletId } });
        return this.rejected(
          orderId,
          input,
          `Wallet holds ${freeKwh(wallet)} kWh free, cannot sell ${amountKwh} kWh`,
        );
      }
    } else {
      // Сколько денег может понадобиться. У лимитной заявки потолок точен; у
      // рыночной его даёт примерка по книге — она книгу не трогает, поэтому
      // отказ по деньгам ничего не съедает.
      const cost =
        input.type === "LIMIT" && limitPrice != null
          ? notionalOf(amountKwh, limitPrice)
          : (this.book.match(taker, corridor, { commit: false }) as MatchResult).notional;
      budget = cost;
      const needed = roundMoney(cost + tradeFee(cost, feePct));
      if (needed > 0) {
        if (!(await this.take("fiat", input.walletId, needed))) {
          const wallet = await prisma.wallet.findUniqueOrThrow({ where: { id: input.walletId } });
          return this.rejected(
            orderId,
            input,
            `Insufficient funds: ${needed} ${this.zone.currency} needed, ${freeFiat(wallet)} available`,
          );
        }
        heldFiat = needed;
      }
    }

    // ——— Синхронный кусок. Бюджет покупателя не даёт исполниться сверх
    // удержанного: между примеркой и матчингом книга могла подорожать.
    const match = this.book.match(
      taker,
      corridor,
      budget != null ? { budget } : {},
    );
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
    // Сколько из удержанного остаётся стоять под остаток заявки. Остальное
    // (потраченное и лишнее) снимет расчёт, сверяя `heldFiat` с этим числом.
    let restingFiat = 0;
    if (
      input.side === OrderSide.BUY &&
      limitPrice != null &&
      (status === OrderStatus.NEW || status === OrderStatus.PARTIALLY_FILLED)
    ) {
      const restingCost = notionalOf(remainingKwh, limitPrice);
      const spent = roundMoney(match.notional + tradeFee(match.notional, feePct));
      restingFiat = Math.min(
        roundMoney(restingCost + tradeFee(restingCost, feePct)),
        Math.max(0, roundMoney(heldFiat - spent)),
      );
    }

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
    // Номер берётся сразу, а запись ждёт в конце: всё, что меняет книгу,
    // обязано произойти **одним синхронным куском**. Иначе вторая заявка,
    // пришедшая пока первая ждёт диск, увидит нетронутую книгу и купит те же
    // кВт·ч второй раз — ровно та ошибка, которую нагрузочный тест нашёл на
    // старом пути в ноябре.
    const { seq, written } = this.journal.enqueue(entry);

    // Мейкеры: исполненное перестаёт быть обещанным этой заявкой. Само
    // удержание снимет расчёт — той же транзакцией, что двигает партии и
    // деньги, — поэтому здесь только счёт «сколько ещё обещано».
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
      heldFiat,
      heldKwh: input.side === OrderSide.SELL ? amountKwh : 0,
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

  /**
   * Снять свою стоящую заявку и вернуть удержанное.
   *
   * Возврат идёт в аренду, а не в базу: снявший заявку вправе тут же
   * предложить те же кВт·ч снова, и платить за это обращением к базе незачем —
   * удержание и так уже стоит. В кошелёк остаток вернётся ближайшей пачкой.
   */
  cancel(orderId: string, walletId: string): boolean {
    const held = this.resting.get(orderId);
    if (!held || held.walletId !== walletId) return false;
    if (!this.book.cancel(orderId)) return false;
    this.resting.delete(orderId);

    const lease = this.leaseOf(walletId);
    lease.kwh = roundKwh(lease.kwh + held.kwhHeld);
    lease.fiat = roundMoney(lease.fiat + held.fiatHeld);
    return true;
  }

  /** Отдать расчёту всё, что накопилось, и очистить очередь. */
  drain(): Pending[] {
    const out = this.pending;
    this.pending = [];
    return out;
  }

  /** Закрыть матчер: вернуть аренду и дописать журнал. */
  async close(): Promise<void> {
    await this.releaseLease();
    await this.journal.close();
  }
}
