import { describe, expect, it } from "vitest";
import { rateForVolume, splitCashback } from "./cashback-split";

const levels = [
  { minVolumeKwh: 0, ratePct: 2 },
  { minVolumeKwh: 100, ratePct: 3 },
  { minVolumeKwh: 500, ratePct: 5 },
];

describe("rateForVolume", () => {
  it("берёт последнюю подходящую ступень", () => {
    expect(rateForVolume(levels, 250)).toEqual({ minVolumeKwh: 100, ratePct: 3 });
  });

  it("ровно порог — это уже новая ступень", () => {
    expect(rateForVolume(levels, 100)).toEqual({ minVolumeKwh: 100, ratePct: 3 });
  });

  it("нулевой объём попадает в первую ступень", () => {
    expect(rateForVolume(levels, 0)).toEqual({ minVolumeKwh: 0, ratePct: 2 });
  });

  it("порядок ступеней во входе значения не имеет", () => {
    const shuffled = [levels[2], levels[0], levels[1]];
    expect(rateForVolume(shuffled, 600)).toEqual({ minVolumeKwh: 500, ratePct: 5 });
  });

  it("нет ступени под объём — ставки нет, а не ноль", () => {
    expect(rateForVolume([{ minVolumeKwh: 100, ratePct: 3 }], 50)).toBeNull();
  });

  it("пустой список ступеней — ставки нет", () => {
    expect(rateForVolume([], 100)).toBeNull();
  });
});

describe("splitCashback", () => {
  const base = {
    saleAmount: 20,
    currency: "EUR",
    levels,
    volumeKwh: 250,
    clientSharePct: 60,
  };

  it("продавец отдаёт по своей ступени, клиент получает долю уровня", () => {
    const out = splitCashback(base);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    // 20 € × 3 % = 0,60; клиенту 60 % от 0,60 = 0,36; программе 0,24.
    expect(out.offered).toBe(0.6);
    expect(out.toClient).toBe(0.36);
    expect(out.toProgram).toBe(0.24);
    expect(out.ratePct).toBe(3);
  });

  it("доля клиента 100 % отдаёт ему всё, программе ноль", () => {
    const out = splitCashback({ ...base, clientSharePct: 100 });
    expect(out.ok && out.toClient).toBe(0.6);
    expect(out.ok && out.toProgram).toBe(0);
  });

  it("доля клиента ноль — весь кэшбэк остаётся программе", () => {
    const out = splitCashback({ ...base, clientSharePct: 0 });
    expect(out.ok && out.toClient).toBe(0);
    expect(out.ok && out.toProgram).toBe(0.6);
  });

  it("клиенту округляется вниз, остаток программе: больше отданного не раздаём", () => {
    // 10 € × 3 % = 0,30; 33 % от 0,30 = 0,099 → 0,09 клиенту, 0,21 программе.
    const out = splitCashback({ ...base, saleAmount: 10, clientSharePct: 33 });
    expect(out.ok && out.toClient).toBe(0.09);
    expect(out.ok && out.toProgram).toBe(0.21);
  });

  it("ставки продавца нет — отказ с причиной, а не ноль", () => {
    expect(splitCashback({ ...base, levels: [] })).toEqual({
      ok: false,
      code: "OFFER_MISSING",
    });
  });

  it("уровня клиента нет — отказ с причиной", () => {
    expect(splitCashback({ ...base, clientSharePct: null })).toEqual({
      ok: false,
      code: "TIER_UNKNOWN",
    });
  });

  it("нулевая продажа — нулевой кэшбэк, но не отказ", () => {
    const out = splitCashback({ ...base, saleAmount: 0 });
    expect(out.ok).toBe(true);
    expect(out.ok && out.offered).toBe(0);
  });

  it("отрицательная продажа невозможна", () => {
    expect(() => splitCashback({ ...base, saleAmount: -5 })).toThrowError(RangeError);
  });

  it("доля вне ста процентов невозможна", () => {
    expect(() => splitCashback({ ...base, clientSharePct: 140 })).toThrowError(RangeError);
  });
});
