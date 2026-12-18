import { describe, expect, it } from "vitest";

import { OrderBook, type BookOrder } from "./book";
import { matchOrder, type RestingOrder, type TakerOrder } from "./matching";

const NO_CORRIDOR = { spotPrice: null, corridorPct: null };

function maker(
  id: string,
  side: "BUY" | "SELL",
  limitPrice: number,
  remainingKwh: number,
  createdAt = 0,
  walletId = `w-${id}`,
): BookOrder {
  return { id, side, limitPrice, remainingKwh, createdAt, walletId };
}

function filled(book: OrderBook, taker: TakerOrder) {
  return book.match(taker, NO_CORRIDOR);
}

describe("книга в памяти: приоритет «цена — время»", () => {
  it("покупатель берёт сначала самую дешёвую заявку", () => {
    const book = new OrderBook();
    book.insert(maker("a", "SELL", 0.3, 5));
    book.insert(maker("b", "SELL", 0.2, 5));
    book.insert(maker("c", "SELL", 0.25, 5));

    const result = filled(book, {
      id: "t",
      side: "BUY",
      type: "MARKET",
      limitPrice: null,
      amountKwh: 12,
      walletId: "taker",
    });

    expect(result.fills.map((f) => [f.makerOrderId, f.amountKwh, f.price])).toEqual([
      ["b", 5, 0.2],
      ["c", 5, 0.25],
      ["a", 2, 0.3],
    ]);
  });

  it("при равной цене первым исполняется тот, кто пришёл раньше", () => {
    const book = new OrderBook();
    book.insert(maker("late", "SELL", 0.2, 5, 2000));
    book.insert(maker("early", "SELL", 0.2, 5, 1000));

    const result = filled(book, {
      id: "t",
      side: "BUY",
      type: "MARKET",
      limitPrice: null,
      amountKwh: 6,
      walletId: "taker",
    });
    expect(result.fills.map((f) => f.makerOrderId)).toEqual(["early", "late"]);
  });

  it("продавец идёт по заявкам покупателей сверху вниз", () => {
    const book = new OrderBook();
    book.insert(maker("low", "BUY", 0.2, 5));
    book.insert(maker("high", "BUY", 0.3, 5));

    const result = filled(book, {
      id: "t",
      side: "SELL",
      type: "MARKET",
      limitPrice: null,
      amountKwh: 10,
      walletId: "taker",
    });
    expect(result.fills.map((f) => f.makerOrderId)).toEqual(["high", "low"]);
  });

  it("исполнение идёт по цене мейкера, а не по цене пришедшего", () => {
    const book = new OrderBook();
    book.insert(maker("a", "SELL", 0.2, 5));
    const result = filled(book, {
      id: "t",
      side: "BUY",
      type: "LIMIT",
      limitPrice: 0.5,
      amountKwh: 5,
      walletId: "taker",
    });
    expect(result.fills[0].price).toBe(0.2);
    expect(result.avgPrice).toBe(0.2);
  });

  it("за предел своей цены лимитная заявка не идёт", () => {
    const book = new OrderBook();
    book.insert(maker("cheap", "SELL", 0.2, 3));
    book.insert(maker("dear", "SELL", 0.4, 3));

    const result = filled(book, {
      id: "t",
      side: "BUY",
      type: "LIMIT",
      limitPrice: 0.3,
      amountKwh: 6,
      walletId: "taker",
    });
    expect(result.filledKwh).toBe(3);
    expect(result.remainingKwh).toBe(3);
  });
});

describe("книга в памяти: состояние после сделки", () => {
  it("частично исполненная заявка остаётся в книге остатком", () => {
    const book = new OrderBook();
    book.insert(maker("a", "SELL", 0.2, 10));

    filled(book, {
      id: "t",
      side: "BUY",
      type: "MARKET",
      limitPrice: null,
      amountKwh: 4,
      walletId: "taker",
    });

    expect(book.get("a")?.remainingKwh).toBe(6);
    expect(book.size).toBe(1);
    expect(book.levels("SELL", 5)).toEqual([{ price: 0.2, amountKwh: 6, orders: 1 }]);
  });

  it("исполненная целиком заявка из книги уходит", () => {
    const book = new OrderBook();
    book.insert(maker("a", "SELL", 0.2, 4));
    filled(book, {
      id: "t",
      side: "BUY",
      type: "MARKET",
      limitPrice: null,
      amountKwh: 4,
      walletId: "taker",
    });
    expect(book.get("a")).toBeUndefined();
    expect(book.size).toBe(0);
    expect(book.levels("SELL", 5)).toEqual([]);
  });

  it("снятая заявка больше не торгуется и не считается в стакане", () => {
    const book = new OrderBook();
    book.insert(maker("a", "SELL", 0.2, 5));
    book.insert(maker("b", "SELL", 0.25, 5));
    expect(book.cancel("a")).toBe(true);
    expect(book.cancel("a")).toBe(false);
    expect(book.size).toBe(1);

    const result = filled(book, {
      id: "t",
      side: "BUY",
      type: "MARKET",
      limitPrice: null,
      amountKwh: 5,
      walletId: "taker",
    });
    expect(result.fills.map((f) => f.makerOrderId)).toEqual(["b"]);
  });

  it("пустой уровень исчезает, а не остаётся нулём в стакане", () => {
    const book = new OrderBook();
    book.insert(maker("a", "SELL", 0.2, 5));
    book.cancel("a");
    expect(book.levels("SELL", 5)).toEqual([]);
    expect(book.bestPrice("SELL")).toBeNull();
  });
});

describe("книга в памяти: кого пропускаем", () => {
  it("свою же заявку не исполняем, а пропускаем и идём дальше", () => {
    const book = new OrderBook();
    book.insert(maker("mine", "SELL", 0.2, 5, 0, "taker"));
    book.insert(maker("other", "SELL", 0.25, 5));

    const result = filled(book, {
      id: "t",
      side: "BUY",
      type: "MARKET",
      limitPrice: null,
      amountKwh: 5,
      walletId: "taker",
    });
    expect(result.fills.map((f) => f.makerOrderId)).toEqual(["other"]);
    expect(result.skipped).toContainEqual({ makerOrderId: "mine", reason: "self-trade" });
    // Пропущенная заявка остаётся в книге: она не исполнена и не снята.
    expect(book.get("mine")?.remainingKwh).toBe(5);
  });

  it("цена вне коридора §16.5 пропускается, а проход продолжается", () => {
    const book = new OrderBook();
    // Дешевле — значит раньше в обходе покупателя: пропустить нужно именно
    // того, до кого проход дошёл, а не того, до кого не дошёл.
    book.insert(maker("far", "SELL", 0.05, 5));
    book.insert(maker("near", "SELL", 0.26, 5));

    const result = book.match(
      {
        id: "t",
        side: "BUY",
        type: "MARKET",
        limitPrice: null,
        amountKwh: 5,
        walletId: "taker",
      },
      { spotPrice: 0.25, corridorPct: 50 },
    );
    expect(result.fills.map((f) => f.makerOrderId)).toEqual(["near"]);
    expect(result.skipped).toContainEqual({ makerOrderId: "far", reason: "outside-corridor" });
  });

  it("пыль не торгуется", () => {
    const book = new OrderBook();
    book.insert(maker("dust", "SELL", 0.2, 0.0004));
    const result = filled(book, {
      id: "t",
      side: "BUY",
      type: "MARKET",
      limitPrice: null,
      amountKwh: 5,
      walletId: "taker",
    });
    expect(result.fills).toHaveLength(0);
    expect(result.filledKwh).toBe(0);
  });
});

// Книга в памяти и `matching.ts` — два исполнения одних правил, и разойтись
// они не имеют права. Случайные книги ловят расхождение вернее, чем список
// случаев: именно так находят ошибку в обходе уровней.
describe("книга в памяти совпадает со старым матчингом", () => {
  function seeded(seed: number) {
    let state = seed >>> 0;
    return () => {
      state = (state * 1664525 + 1013904223) >>> 0;
      return state / 4294967296;
    };
  }

  it("на ста случайных книгах сделки совпадают до копейки", () => {
    for (let round = 0; round < 100; round += 1) {
      const rnd = seeded(round + 1);
      const resting: RestingOrder[] = [];
      const count = 2 + Math.floor(rnd() * 20);
      for (let i = 0; i < count; i += 1) {
        resting.push({
          id: `m${i}`,
          side: rnd() < 0.5 ? "SELL" : "BUY",
          limitPrice: Math.round((0.1 + rnd() * 0.4) * 10000) / 10000,
          remainingKwh: Math.round((0.5 + rnd() * 20) * 1000) / 1000,
          createdAt: Math.floor(rnd() * 1000),
          walletId: `w${Math.floor(rnd() * 4)}`,
        });
      }

      const taker: TakerOrder = {
        id: "t",
        side: rnd() < 0.5 ? "BUY" : "SELL",
        type: rnd() < 0.5 ? "MARKET" : "LIMIT",
        limitPrice: Math.round((0.1 + rnd() * 0.4) * 10000) / 10000,
        amountKwh: Math.round((1 + rnd() * 40) * 1000) / 1000,
        walletId: `w${Math.floor(rnd() * 4)}`,
      };
      const corridor =
        rnd() < 0.5 ? NO_CORRIDOR : { spotPrice: 0.25, corridorPct: 40 + Math.floor(rnd() * 60) };

      const book = new OrderBook();
      for (const order of resting) book.insert({ ...order } as BookOrder);

      const expected = matchOrder(taker, resting, corridor);
      const actual = book.match(taker, corridor);

      expect(actual.fills, `раунд ${round}`).toEqual(expected.fills);
      expect(actual.filledKwh, `раунд ${round}`).toBe(expected.filledKwh);
      expect(actual.remainingKwh, `раунд ${round}`).toBe(expected.remainingKwh);
      expect(actual.notional, `раунд ${round}`).toBe(expected.notional);
      expect(actual.avgPrice, `раунд ${round}`).toBe(expected.avgPrice);
    }
  });
});

// §17 просит 5000 заявок в секунду на зону. В памяти проверяется верхняя
// граница самого матчинга: если её не хватает, остальное обсуждать не о чем.
// Порог нарочно низкий (20 000/с на этой машине выходит в разы больше): тест
// ловит обвал сложности — например, сортировку всей книги на каждой заявке, —
// а не меряет железо.
describe("§17: скорость книги в памяти", () => {
  it("держит 20 000 заявок в секунду по книге из 10 000 заявок", () => {
    const book = new OrderBook();
    for (let i = 0; i < 10_000; i += 1) {
      book.insert(
        maker(`m${i}`, i % 2 === 0 ? "SELL" : "BUY", 0.2 + (i % 500) / 10000, 5, i, `w${i % 1000}`),
      );
    }

    const orders = 20_000;
    const started = process.hrtime.bigint();
    for (let i = 0; i < orders; i += 1) {
      book.match(
        {
          id: `t${i}`,
          side: i % 2 === 0 ? "BUY" : "SELL",
          type: "LIMIT",
          limitPrice: i % 2 === 0 ? 0.21 : 0.24,
          amountKwh: 0.5,
          walletId: "taker",
        },
        NO_CORRIDOR,
      );
    }
    const seconds = Number(process.hrtime.bigint() - started) / 1e9;
    const perSecond = orders / seconds;

    expect(perSecond).toBeGreaterThan(20_000);
  });
});

describe("примерка не трогает книгу", () => {
  it("`commit: false` возвращает те же сделки и оставляет остатки целыми", () => {
    const book = new OrderBook();
    book.insert(maker("a", "SELL", 0.2, 5));
    book.insert(maker("b", "SELL", 0.25, 5));
    const taker: TakerOrder = {
      id: "t",
      side: "BUY",
      type: "MARKET",
      limitPrice: null,
      amountKwh: 8,
      walletId: "taker",
    };

    const dry = book.match(taker, NO_CORRIDOR, { commit: false });
    expect(book.get("a")?.remainingKwh).toBe(5);
    expect(book.get("b")?.remainingKwh).toBe(5);
    expect(book.size).toBe(2);

    const real = book.match(taker, NO_CORRIDOR);
    expect(real.fills).toEqual(dry.fills);
    expect(real.filledKwh).toBe(dry.filledKwh);
    expect(book.get("a")).toBeUndefined();
    expect(book.get("b")?.remainingKwh).toBe(2);
  });

  it("одна заявка съедает двоих, и остаток второго считается верно", () => {
    const book = new OrderBook();
    book.insert(maker("a", "SELL", 0.2, 3, 1));
    book.insert(maker("b", "SELL", 0.2, 3, 2));
    const result = book.match(
      {
        id: "t",
        side: "BUY",
        type: "MARKET",
        limitPrice: null,
        amountKwh: 5,
        walletId: "taker",
      },
      NO_CORRIDOR,
    );
    expect(result.fills.map((f) => [f.makerOrderId, f.amountKwh])).toEqual([
      ["a", 3],
      ["b", 2],
    ]);
    expect(book.get("b")?.remainingKwh).toBe(1);
  });
});

describe("бюджет покупателя: исполняется столько, сколько денег удержано", () => {
  it("рыночная покупка обрывается на границе бюджета", () => {
    const book = new OrderBook();
    book.insert(maker("a", "SELL", 0.2, 5, 1));
    book.insert(maker("b", "SELL", 0.3, 5, 2));
    const result = book.match(
      { id: "t", side: "BUY", type: "MARKET", limitPrice: null, amountKwh: 10, walletId: "taker" },
      NO_CORRIDOR,
      // 1 EUR хватает на 5 кВт·ч по 0,2 (это 1,0) и ни на что дальше.
      { budget: 1 },
    );
    expect(result.notional).toBeLessThanOrEqual(1);
    expect(result.filledKwh).toBe(5);
    expect(book.get("b")?.remainingKwh).toBe(5);
  });

  it("бюджета хватает на часть уровня — берётся часть", () => {
    const book = new OrderBook();
    book.insert(maker("a", "SELL", 0.2, 10, 1));
    const result = book.match(
      { id: "t", side: "BUY", type: "MARKET", limitPrice: null, amountKwh: 10, walletId: "taker" },
      NO_CORRIDOR,
      { budget: 0.6 },
    );
    expect(result.filledKwh).toBe(3);
    expect(result.notional).toBeCloseTo(0.6, 6);
    expect(book.get("a")?.remainingKwh).toBe(7);
  });

  it("нулевой бюджет не берёт ничего и книгу не трогает", () => {
    const book = new OrderBook();
    book.insert(maker("a", "SELL", 0.2, 10, 1));
    const result = book.match(
      { id: "t", side: "BUY", type: "MARKET", limitPrice: null, amountKwh: 10, walletId: "taker" },
      NO_CORRIDOR,
      { budget: 0 },
    );
    expect(result.filledKwh).toBe(0);
    expect(book.get("a")?.remainingKwh).toBe(10);
  });

  it("продавца бюджет не касается", () => {
    const book = new OrderBook();
    book.insert(maker("a", "BUY", 0.2, 10, 1));
    const result = book.match(
      { id: "t", side: "SELL", type: "MARKET", limitPrice: null, amountKwh: 10, walletId: "taker" },
      NO_CORRIDOR,
      { budget: 0 },
    );
    expect(result.filledKwh).toBe(10);
  });
});
