// Машина состояний роумингового сеанса — этап 1 единого ТЗ, пункт 6 перечня
// сдачи, и раздел «Исключения» оттуда же.

import { describe, it, expect } from "vitest";
import {
  applyEvent,
  dueActions,
  InvalidTransitionError,
  START_TIMEOUT_MS,
  CDR_DELAY_NOTICE_MS,
  CDR_ESCALATION_MS,
} from "./session-state";

describe("applyEvent — переходы", () => {
  it("удачный путь: старт, зарядка, стоп, CDR", () => {
    expect(applyEvent("STARTING", "startAccepted")).toEqual({
      state: "CHARGING",
      money: "none",
    });
    expect(applyEvent("CHARGING", "stopRequested")).toEqual({
      state: "STOPPING",
      money: "none",
    });
    expect(applyEvent("STOPPING", "sessionEnded")).toEqual({
      state: "COMPLETED",
      money: "none",
    });
    expect(applyEvent("COMPLETED", "cdrWithinHold")).toEqual({
      state: "SETTLED",
      money: "capture",
    });
  });

  it("станция отказала или молчит — холд отпускается", () => {
    expect(applyEvent("STARTING", "startRejected")).toEqual({
      state: "FAILED",
      money: "release",
    });
    expect(applyEvent("STARTING", "timeout")).toEqual({
      state: "FAILED",
      money: "release",
    });
  });

  it("CDR больше холда — доплата", () => {
    expect(applyEvent("COMPLETED", "cdrOverHold")).toEqual({
      state: "PAYMENT_DUE",
      money: "none",
    });
    expect(applyEvent("PAYMENT_DUE", "extraCharged")).toEqual({
      state: "SETTLED",
      money: "chargeExtra",
    });
  });

  it("кабель вынут на станции — сеанс завершён", () => {
    expect(applyEvent("CHARGING", "cableUnplugged")).toEqual({
      state: "COMPLETED",
      money: "none",
    });
  });

  it("израсходован холд — останов", () => {
    expect(applyEvent("CHARGING", "holdExhausted")).toEqual({
      state: "STOPPING",
      money: "none",
    });
  });

  it("кабель вынут, пока шёл останов, — тоже завершение", () => {
    expect(applyEvent("STOPPING", "cableUnplugged")).toEqual({
      state: "COMPLETED",
      money: "none",
    });
  });
});

describe("applyEvent — повторы и отказы", () => {
  it("повтор CDR ничего не двигает второй раз", () => {
    // Хаб присылает CDR дважды — идемпотентность по cdr_id требует ТЗ прямо.
    expect(applyEvent("SETTLED", "cdrWithinHold")).toEqual({
      state: "SETTLED",
      money: "none",
    });
    expect(applyEvent("SETTLED", "cdrOverHold")).toEqual({
      state: "SETTLED",
      money: "none",
    });
    expect(applyEvent("FAILED", "timeout")).toEqual({
      state: "FAILED",
      money: "none",
    });
    expect(applyEvent("FAILED", "startRejected")).toEqual({
      state: "FAILED",
      money: "none",
    });
  });

  it("повторная доставка «кабель вынут» ничего не двигает — хаб вправе прислать её дважды", () => {
    // Уведомление вида End приходит от станции через хаб, и прийти оно может
    // и после CDR: до 20 декабря такой повтор был исключением, то есть 500 в
    // ответ хабу и бесконечный повтор с его стороны.
    for (const state of ["COMPLETED", "SETTLED", "PAYMENT_DUE"] as const) {
      expect(applyEvent(state, "cableUnplugged")).toEqual({ state, money: "none" });
    }
  });

  it("повтор конца сеанса после расчёта — тоже не ошибка", () => {
    expect(applyEvent("PAYMENT_DUE", "sessionEnded")).toEqual({
      state: "PAYMENT_DUE",
      money: "none",
    });
  });

  it("повтор стопа, пока сеанс уже останавливается, — не ошибка", () => {
    expect(applyEvent("STOPPING", "stopRequested")).toEqual({
      state: "STOPPING",
      money: "none",
    });
  });

  it("запрещённый переход — отказ с названиями", () => {
    expect(() => applyEvent("COMPLETED", "startAccepted")).toThrow(
      InvalidTransitionError,
    );
    expect(() => applyEvent("SETTLED", "stopRequested")).toThrow(
      /SETTLED/,
    );
    expect(() => applyEvent("STARTING", "cdrWithinHold")).toThrow(
      /cdrWithinHold/,
    );
    expect(() => applyEvent("PAYMENT_DUE", "startAccepted")).toThrow(
      InvalidTransitionError,
    );
  });

  it("деньги двигает не машина: она только называет требуемое действие", () => {
    const moves = new Set(
      (
        [
          applyEvent("STARTING", "startRejected"),
          applyEvent("COMPLETED", "cdrWithinHold"),
          applyEvent("PAYMENT_DUE", "extraCharged"),
        ] as const
      ).map((result) => result.money),
    );
    expect(moves).toEqual(new Set(["release", "capture", "chargeExtra"]));
  });
});

describe("dueActions — сроки", () => {
  const t0 = new Date("2026-12-19T12:00:00Z");
  const at = (ms: number) => new Date(t0.getTime() + ms);

  it("60 секунд на ответ станции", () => {
    expect(START_TIMEOUT_MS).toBe(60_000);
    expect(dueActions({ state: "STARTING", since: t0 }, at(59_000))).toEqual([]);
    expect(dueActions({ state: "STARTING", since: t0 }, at(61_000))).toEqual([
      "cancelAndRelease",
    ]);
  });

  it("24 часа без итога — сказать водителю, 48 — спросить хаб", () => {
    expect(CDR_DELAY_NOTICE_MS).toBe(24 * 3_600_000);
    expect(CDR_ESCALATION_MS).toBe(48 * 3_600_000);
    expect(dueActions({ state: "COMPLETED", since: t0 }, at(23 * 3_600_000))).toEqual(
      [],
    );
    expect(dueActions({ state: "COMPLETED", since: t0 }, at(25 * 3_600_000))).toEqual(
      ["notifyDelay"],
    );
    expect(dueActions({ state: "COMPLETED", since: t0 }, at(49 * 3_600_000))).toEqual(
      ["notifyDelay", "askHub"],
    );
  });

  it("у зарядки и расчёта сроков нет", () => {
    expect(dueActions({ state: "CHARGING", since: t0 }, at(49 * 3_600_000))).toEqual(
      [],
    );
    expect(dueActions({ state: "SETTLED", since: t0 }, at(49 * 3_600_000))).toEqual(
      [],
    );
    expect(
      dueActions({ state: "PAYMENT_DUE", since: t0 }, at(49 * 3_600_000)),
    ).toEqual([]);
  });
});
