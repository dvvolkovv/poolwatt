// Возраст последней удачной выгрузки — чистая часть: как читается возраст и
// когда он означает «устарел».

import { describe, expect, it } from "vitest";

import {
  SYNC_WATCH,
  freshnessOf,
  staleSummary,
} from "./hub-sync-health";

const NOW = new Date("2026-12-20T12:00:00.000Z");
const MINUTE = 60_000;
const HOUR = 3_600_000;

describe("возраст выгрузки", () => {
  it("смотрит за четырьмя выгрузками: станции, состояния и обе ценовые", () => {
    expect(SYNC_WATCH.map((w) => w.action)).toEqual([
      "pullEvseData",
      "pullEvseStatus",
      "pullPricingProductData",
      "pullEvsePricing",
    ]);
  });

  it("выгрузки не было ни разу — «никогда», а не нулевой возраст", () => {
    const row = freshnessOf("pullEvseData", null, NOW);
    expect(row).toMatchObject({ state: "never", ageMs: null, lastOkAt: null });
  });

  it("суточная выгрузка свежа в пределах суток", () => {
    const row = freshnessOf("pullEvseData", new Date(NOW.getTime() - 23 * HOUR), NOW);
    expect(row.state).toBe("fresh");
    expect(row.ageMs).toBe(23 * HOUR);
  });

  it("каталог старше суток — «устарел»: водителю показывают цены, которых уже нет", () => {
    expect(freshnessOf("pullEvseData", new Date(NOW.getTime() - 25 * HOUR), NOW).state).toBe(
      "stale",
    );
    expect(
      freshnessOf("pullEvsePricing", new Date(NOW.getTime() - 25 * HOUR), NOW).state,
    ).toBe("stale");
  });

  it("у состояний срок свой: пятиминутная выгрузка стареет за четверть часа", () => {
    expect(freshnessOf("pullEvseStatus", new Date(NOW.getTime() - 10 * MINUTE), NOW).state).toBe(
      "fresh",
    );
    expect(freshnessOf("pullEvseStatus", new Date(NOW.getTime() - 20 * MINUTE), NOW).state).toBe(
      "stale",
    );
  });

  it("сводка называет поимённо то, что устарело или не было ни разу", () => {
    const rows = [
      freshnessOf("pullEvseData", new Date(NOW.getTime() - 25 * HOUR), NOW),
      freshnessOf("pullEvseStatus", new Date(NOW.getTime() - MINUTE), NOW),
      freshnessOf("pullPricingProductData", null, NOW),
      freshnessOf("pullEvsePricing", new Date(NOW.getTime() - HOUR), NOW),
    ];
    const summary = staleSummary(rows);
    expect(summary.ok).toBe(false);
    expect(summary.stale).toEqual(["pullEvseData"]);
    expect(summary.never).toEqual(["pullPricingProductData"]);
  });

  it("всё свежо — сводка это и говорит", () => {
    const rows = SYNC_WATCH.map((w) => freshnessOf(w.action, new Date(NOW.getTime() - MINUTE), NOW));
    expect(staleSummary(rows)).toMatchObject({ ok: true, stale: [], never: [] });
  });
});
