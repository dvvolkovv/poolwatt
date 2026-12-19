import { describe, expect, it } from "vitest";
import { STATUS_MAX_AGE_MS, freshnessOf } from "./freshness";

const now = new Date("2026-12-19T12:00:00.000Z");

describe("freshnessOf", () => {
  it("свежий статус моложе минуты", () => {
    const f = freshnessOf(new Date(now.getTime() - 30_000), now);
    expect(f).toEqual({ known: true, ageMs: 30_000, ageMinutes: 0, stale: false });
  });

  it("статус старше минуты помечен и назван в минутах", () => {
    const f = freshnessOf(new Date(now.getTime() - 185_000), now);
    expect(f.stale).toBe(true);
    expect(f.ageMinutes).toBe(3);
  });

  it("ровно порог ещё не устарел", () => {
    expect(freshnessOf(new Date(now.getTime() - STATUS_MAX_AGE_MS), now).stale).toBe(false);
  });

  it("статуса не было вовсе — это не нулевой возраст", () => {
    expect(freshnessOf(null, now)).toEqual({
      known: false,
      ageMs: null,
      ageMinutes: null,
      stale: true,
    });
  });

  it("время из будущего считается свежим, а не отрицательным", () => {
    const f = freshnessOf(new Date(now.getTime() + 5_000), now);
    expect(f.ageMs).toBe(0);
    expect(f.stale).toBe(false);
  });
});
