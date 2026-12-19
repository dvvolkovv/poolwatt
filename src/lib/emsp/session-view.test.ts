import { describe, expect, it } from "vitest";
import { buildSessionView, HOLD_WARN_RATIO } from "./session-view";

const base = {
  status: "CHARGING" as const,
  currency: "EUR",
  holdAmount: 40,
  energyKwh: 12.5,
  runningCost: 10,
  startedAt: new Date("2026-12-19T10:00:00.000Z"),
  lastSeenAt: new Date("2026-12-19T10:30:00.000Z"),
  endedAt: null,
};
const now = new Date("2026-12-19T10:30:20.000Z");

describe("buildSessionView", () => {
  it("длительность считается до последнего слова хаба, а не до «сейчас»", () => {
    expect(buildSessionView(base, now).durationSec).toBe(1800);
  });

  it("доля удержания — от суммы холда", () => {
    expect(buildSessionView(base, now).holdUsedPercent).toBe(25);
  });

  it("за 80 % холда поднимается признак", () => {
    const v = buildSessionView({ ...base, runningCost: 32 }, now);
    expect(v.holdUsedPercent).toBe(HOLD_WARN_RATIO * 100);
    expect(v.holdWarning).toBe(true);
  });

  it("стоимости ещё нет — доли нет, а не ноль процентов", () => {
    const v = buildSessionView({ ...base, runningCost: null }, now);
    expect(v.holdUsedPercent).toBeNull();
    expect(v.holdWarning).toBe(false);
  });

  it("холд нулевой — на ноль не делим", () => {
    expect(buildSessionView({ ...base, holdAmount: 0 }, now).holdUsedPercent).toBeNull();
  });

  it("доля не вылезает за сто процентов", () => {
    expect(buildSessionView({ ...base, runningCost: 60 }, now).holdUsedPercent).toBe(100);
  });

  it("законченный сеанс считает длительность до конца", () => {
    const v = buildSessionView(
      { ...base, status: "COMPLETED", endedAt: new Date("2026-12-19T11:00:00.000Z") },
      now,
    );
    expect(v.durationSec).toBe(3600);
    expect(v.live).toBe(false);
  });

  it("сеанс, о котором хаб давно молчит, помечен устаревшим", () => {
    const v = buildSessionView(base, new Date("2026-12-19T10:35:00.000Z"));
    expect(v.freshness.stale).toBe(true);
  });

  it("ещё не стартовавший сеанс не показывает времени", () => {
    const v = buildSessionView(
      { ...base, status: "STARTING", startedAt: null, energyKwh: 0, runningCost: null },
      now,
    );
    expect(v.durationSec).toBeNull();
    expect(v.live).toBe(true);
  });

  it("ожидание итога от оператора названо состоянием, а не молчанием", () => {
    const v = buildSessionView(
      { ...base, status: "COMPLETED", endedAt: new Date("2026-12-19T10:30:00.000Z") },
      now,
    );
    expect(v.awaitingCdr).toBe(true);
  });

  it("рассчитанный сеанс итога больше не ждёт", () => {
    const v = buildSessionView({ ...base, status: "SETTLED" }, now);
    expect(v.awaitingCdr).toBe(false);
    expect(v.live).toBe(false);
  });
});
