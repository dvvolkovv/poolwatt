// Книга заявок в оперативной памяти — §17 («от 5000 заявок в секунду на
// зону»).
//
// Зачем она нужна: сегодня каждая заявка читает книгу из Postgres под
// `FOR UPDATE`, и заявки одной зоны выстраиваются в очередь за этой
// блокировкой. Пока книга живёт в базе, тысячи заявок в секунду недостижимы —
// это тысячи транзакций в секунду на одну зону.
//
// Что здесь есть: уровни цен в отсортированном массиве, в уровне — очередь по
// времени. Вставка ищет уровень двоичным поиском, матчинг идёт от лучшей цены
// и не трогает остальную книгу, снятие работает по карте «id → уровень».
// Сортировки всей книги на каждой заявке — главной причины обвала — здесь нет.
//
// Чего здесь нет: Prisma, времени и денег. Правила матчинга тоже не
// переписаны — предикаты берутся из `matching.ts`, который остаётся
// единственным местом, где они записаны. Два описания одних правил
// неизбежно разошлись бы, а расходятся они в деньгах.

import { type Corridor, isPriceInCorridor } from "./corridor";
import {
  crossesLimit,
  type Fill,
  type MatchResult,
  type Side,
  type TakerOrder,
} from "./matching";
import {
  floorKwh,
  isKwhDust,
  notional as notionalOf,
  roundKwh,
  roundMoney,
  roundPrice,
} from "./precision";

/** Заявка, стоящая в книге. Рыночные заявки в книге не стоят. */
export interface BookOrder {
  id: string;
  side: Side;
  /** На сетке 0,0001 — книга держит цены округлёнными, как и база. */
  limitPrice: number;
  remainingKwh: number;
  /** Эпоха в миллисекундах: по ней решается, кто раньше. */
  createdAt: number;
  /** Нужен для запрета самосделки. */
  walletId?: string;
}

export interface BookLevel {
  price: number;
  amountKwh: number;
  orders: number;
}

/** Цена уходит в ключ целым числом: ключ по дробному числу сравнивать нельзя. */
const tickOf = (price: number): number => Math.round(roundPrice(price) * 10_000);

interface Level {
  tick: number;
  price: number;
  /** Очередь по времени. Исполненные уходят из головы, снятые гасятся на месте. */
  queue: BookOrder[];
  head: number;
  live: number;
  amountKwh: number;
}

class BookSide {
  /** Цены по возрастанию; обход ведётся с нужного конца. */
  private readonly ticks: number[] = [];
  private readonly levels = new Map<number, Level>();

  get levelCount(): number {
    return this.levels.size;
  }

  insert(order: BookOrder): void {
    const tick = tickOf(order.limitPrice);
    let level = this.levels.get(tick);
    if (!level) {
      level = { tick, price: tick / 10_000, queue: [], head: 0, live: 0, amountKwh: 0 };
      this.levels.set(tick, level);
      this.ticks.splice(this.lowerBound(tick), 0, tick);
    }
    // Обычно заявки приходят по возрастанию времени, и это ветка O(1). Разбор
    // книги из базы при подъёме процесса тоже идёт по времени; вставка в
    // середину нужна лишь на всякий случай и не должна ломать приоритет.
    if (level.queue.length > 0 && level.queue[level.queue.length - 1].createdAt > order.createdAt) {
      let at = level.queue.length;
      while (at > level.head && level.queue[at - 1].createdAt > order.createdAt) at -= 1;
      level.queue.splice(at, 0, order);
    } else {
      level.queue.push(order);
    }
    level.live += 1;
    level.amountKwh = roundKwh(level.amountKwh + order.remainingKwh);
  }

  /** Двоичный поиск места цены в отсортированном массиве. */
  private lowerBound(tick: number): number {
    let lo = 0;
    let hi = this.ticks.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.ticks[mid] < tick) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  levelAt(tick: number): Level | undefined {
    return this.levels.get(tick);
  }

  /** Уровни от лучшей цены: покупателю — по возрастанию, продавцу — наоборот. */
  *walk(ascending: boolean): Generator<Level> {
    if (ascending) {
      for (let i = 0; i < this.ticks.length; i += 1) {
        const level = this.levels.get(this.ticks[i]);
        if (level && level.live > 0) yield level;
      }
    } else {
      for (let i = this.ticks.length - 1; i >= 0; i -= 1) {
        const level = this.levels.get(this.ticks[i]);
        if (level && level.live > 0) yield level;
      }
    }
  }

  /** Убрать исполненные из головы и пустой уровень — из книги целиком. */
  prune(level: Level): void {
    while (level.head < level.queue.length && level.queue[level.head].remainingKwh <= 0) {
      level.head += 1;
    }
    if (level.live > 0) return;
    this.levels.delete(level.tick);
    const at = this.lowerBound(level.tick);
    if (this.ticks[at] === level.tick) this.ticks.splice(at, 1);
  }

  consumed(level: Level, amountKwh: number, closed: boolean): void {
    level.amountKwh = roundKwh(level.amountKwh - amountKwh);
    if (closed) level.live -= 1;
  }

  best(ascending: boolean): Level | null {
    for (const level of this.walk(ascending)) return level;
    return null;
  }

  levelsView(ascending: boolean, depth: number): BookLevel[] {
    const out: BookLevel[] = [];
    for (const level of this.walk(ascending)) {
      if (out.length >= depth) break;
      let orders = 0;
      for (let i = level.head; i < level.queue.length; i += 1) {
        if (level.queue[i].remainingKwh > 0) orders += 1;
      }
      if (orders === 0) continue;
      out.push({ price: level.price, amountKwh: roundKwh(level.amountKwh), orders });
    }
    return out;
  }
}

/**
 * Книга одной пары «зона + интервал». Один писатель: все изменения идут через
 * один поток, поэтому блокировок здесь нет и быть не должно.
 */
export class OrderBook {
  private readonly sides: Record<Side, BookSide> = {
    BUY: new BookSide(),
    SELL: new BookSide(),
  };
  private readonly index = new Map<string, { side: Side; tick: number }>();

  /** Сколько живых заявок стоит в книге. */
  get size(): number {
    return this.index.size;
  }

  insert(order: BookOrder): void {
    if (this.index.has(order.id)) throw new Error(`Order ${order.id} is already in the book`);
    if (!(order.remainingKwh > 0)) return;
    const stored: BookOrder = { ...order, limitPrice: roundPrice(order.limitPrice) };
    this.sides[stored.side].insert(stored);
    this.index.set(stored.id, { side: stored.side, tick: tickOf(stored.limitPrice) });
  }

  get(id: string): BookOrder | undefined {
    const at = this.index.get(id);
    if (!at) return undefined;
    const level = this.sides[at.side].levelAt(at.tick);
    if (!level) return undefined;
    for (let i = level.head; i < level.queue.length; i += 1) {
      if (level.queue[i].id === id) return level.queue[i];
    }
    return undefined;
  }

  /** Снять заявку. `false` — её в книге уже нет: исполнена или снята раньше. */
  cancel(id: string): boolean {
    const order = this.get(id);
    if (!order) return false;
    const at = this.index.get(id)!;
    const side = this.sides[at.side];
    const level = side.levelAt(at.tick)!;
    side.consumed(level, order.remainingKwh, true);
    order.remainingKwh = 0;
    this.index.delete(id);
    side.prune(level);
    return true;
  }

  bestPrice(side: Side): number | null {
    // Лучшая цена покупки — самая высокая, лучшая цена продажи — самая низкая.
    const level = this.sides[side].best(side === "SELL");
    return level ? level.price : null;
  }

  levels(side: Side, depth = 10): BookLevel[] {
    return this.sides[side].levelsView(side === "SELL", depth);
  }

  /** Все живые заявки — для сверки с базой и для тестов. */
  snapshot(): BookOrder[] {
    const out: BookOrder[] = [];
    for (const side of ["BUY", "SELL"] as Side[]) {
      for (const level of this.sides[side].walk(true)) {
        for (let i = level.head; i < level.queue.length; i += 1) {
          if (level.queue[i].remainingKwh > 0) out.push(level.queue[i]);
        }
      }
    }
    return out;
  }

  /**
   * Исполнить пришедшую заявку по книге. Книга при этом меняется: остатки
   * мейкеров уменьшаются, исполненные целиком уходят.
   *
   * Правила те же, что у `matchOrder`, и это проверяется случайными книгами в
   * `book.test.ts`: цена мейкера, приоритет «цена — время», коридор §16.5,
   * запрет самосделки, пыль.
   */
  /**
   * `budget` — потолок стоимости для покупателя (§17): больше этой суммы
   * сделок не набирается, остальное у рыночной заявки истекает. Нужен потому,
   * что матчер удерживает деньги **до** матчинга, а между удержанием и
   * матчингом книга могла подорожать: исполняться сверх удержанного нельзя.
   * Продавца бюджет не касается — он не платит, а получает.
   */
  match(
    taker: TakerOrder,
    corridor: Corridor | Record<string, never>,
    options: { commit?: boolean; budget?: number } = {},
  ): MatchResult {
    const amount = roundKwh(taker.amountKwh);
    if (!(amount > 0)) {
      throw new RangeError(`Taker amount must be positive, got ${taker.amountKwh}`);
    }
    if (taker.type === "LIMIT" && taker.limitPrice == null) {
      throw new RangeError("A LIMIT order requires a limit price");
    }

    const c: Corridor = {
      spotPrice: "spotPrice" in corridor ? (corridor.spotPrice ?? null) : null,
      corridorPct: "corridorPct" in corridor ? (corridor.corridorPct ?? null) : null,
    };

    const makerSide: Side = taker.side === "BUY" ? "SELL" : "BUY";
    const side = this.sides[makerSide];
    const commit = options.commit ?? true;
    const budget = options.budget;
    let budgetExhausted = false;
    const taken: { level: Level; maker: BookOrder; fillKwh: number }[] = [];
    const consumedByMaker = new Map<string, number>();
    const fills: Fill[] = [];
    const skipped: MatchResult["skipped"] = [];
    let remaining = amount;
    let totalNotional = 0;

    const touched: Level[] = [];

    for (const level of side.walk(makerSide === "SELL")) {
      if (isKwhDust(remaining) || budgetExhausted) break;
      const makerPrice = roundPrice(level.price);
      // Цены отсортированы: первый уровень за пределом цены пришедшего значит,
      // что и все следующие за пределом.
      if (!crossesLimit(taker, makerPrice)) break;

      touched.push(level);

      for (let i = level.head; i < level.queue.length; i += 1) {
        if (isKwhDust(remaining)) break;
        const maker = level.queue[i];
        // Снятая или уже исполненная заявка лежит в очереди до прохода: её
        // не пропускают как «пыль», её просто нет.
        if (maker.remainingKwh <= 0) continue;

        // Остаток мейкера в этом же проходе мог уже уйти под предыдущую
        // порцию: пока изменения не применены, вычитаем их на лету.
        const makerLeft = roundKwh(maker.remainingKwh - (consumedByMaker.get(maker.id) ?? 0));
        if (makerLeft <= 0) continue;

        if (isKwhDust(makerLeft)) {
          skipped.push({ makerOrderId: maker.id, reason: "dust" });
          continue;
        }
        if (taker.walletId != null && maker.walletId === taker.walletId) {
          skipped.push({ makerOrderId: maker.id, reason: "self-trade" });
          continue;
        }
        if (!isPriceInCorridor(makerPrice, c)) {
          skipped.push({ makerOrderId: maker.id, reason: "outside-corridor" });
          continue;
        }

        let fillKwh = floorKwh(Math.min(remaining, makerLeft));
        if (budget != null && taker.side === "BUY") {
          const left = roundMoney(budget - totalNotional);
          if (left <= 0) {
            budgetExhausted = true;
            break;
          }
          if (notionalOf(fillKwh, makerPrice) > left) {
            fillKwh = floorKwh(left / makerPrice);
          }
        }
        if (isKwhDust(fillKwh)) {
          skipped.push({ makerOrderId: maker.id, reason: "dust" });
          continue;
        }

        fills.push({ makerOrderId: maker.id, amountKwh: fillKwh, price: makerPrice });
        totalNotional = roundMoney(totalNotional + notionalOf(fillKwh, makerPrice));
        remaining = roundKwh(remaining - fillKwh);

        // Изменения книги копятся и применяются в конце: примерка (`commit:
        // false`) обязана оставить книгу нетронутой, иначе проверка денег
        // покупателя съедала бы чужие заявки ещё до отказа.
        taken.push({ level, maker, fillKwh });
        consumedByMaker.set(maker.id, roundKwh((consumedByMaker.get(maker.id) ?? 0) + fillKwh));
      }
    }

    if (commit) {
      for (const { level, maker, fillKwh } of taken) {
        maker.remainingKwh = roundKwh(maker.remainingKwh - fillKwh);
        const closed = maker.remainingKwh <= 0 || isKwhDust(maker.remainingKwh);
        if (closed) {
          maker.remainingKwh = 0;
          this.index.delete(maker.id);
        }
        side.consumed(level, fillKwh, closed);
      }
      for (const level of touched) side.prune(level);
    }

    const filledKwh = roundKwh(amount - remaining);
    return {
      fills,
      filledKwh,
      remainingKwh: isKwhDust(remaining) ? 0 : remaining,
      notional: totalNotional,
      avgPrice: filledKwh > 0 ? roundPrice(totalNotional / filledKwh) : null,
      skipped,
    };
  }
}
