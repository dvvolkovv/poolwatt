import { describe, expect, it } from "vitest";
import {
  formatInterval,
  pickInterval,
  pickZone,
  ladderIntervals,
} from "./terminal-view";

const ZONES = [
  { id: "z1", code: "LT", intervalMinutes: 60 },
  { id: "z2", code: "SK", intervalMinutes: 15 },
];

describe("pickZone", () => {
  it("находит зону по коду", () => {
    expect(pickZone(ZONES, "SK")?.id).toBe("z2");
  });

  it("не придирается к регистру: код в адресе пишет человек", () => {
    expect(pickZone(ZONES, "sk")?.id).toBe("z2");
  });

  it("без кода и на неизвестном коде берёт первую зону", () => {
    expect(pickZone(ZONES, undefined)?.id).toBe("z1");
    expect(pickZone(ZONES, "NOSUCH")?.id).toBe("z1");
  });

  it("на пустом списке зон отвечает null, а не падает", () => {
    expect(pickZone([], "LT")).toBeNull();
  });
});

describe("pickInterval", () => {
  const now = new Date("2026-12-06T14:37:00.000Z");

  it("без параметра — интервал, который торгуется прямо сейчас", () => {
    expect(pickInterval(60, undefined, now).toISOString()).toBe(
      "2026-12-06T14:00:00.000Z",
    );
  });

  it("параметр округляется к началу своего интервала", () => {
    expect(pickInterval(60, "2026-12-06T17:42:00.000Z", now).toISOString()).toBe(
      "2026-12-06T17:00:00.000Z",
    );
  });

  it("мусор в адресе не ломает экран: берётся текущий интервал", () => {
    expect(pickInterval(60, "вчера", now).toISOString()).toBe(
      "2026-12-06T14:00:00.000Z",
    );
  });

  it("считает по шагу зоны, а не по часу", () => {
    expect(pickInterval(15, undefined, now).toISOString()).toBe(
      "2026-12-06T14:30:00.000Z",
    );
  });
});

describe("ladderIntervals", () => {
  const now = new Date("2026-12-06T14:37:00.000Z");

  it("начинается с интервала, который идёт сейчас", () => {
    expect(ladderIntervals(now, 60, 4, pickInterval(60, undefined, now))[0].toISOString())
      .toBe("2026-12-06T14:00:00.000Z");
  });

  it("длиной ровно столько, сколько просили", () => {
    expect(ladderIntervals(now, 60, 12, pickInterval(60, undefined, now))).toHaveLength(12);
  });

  // Ссылкой на завтрашний интервал делятся и её открывают: выбранная клетка
  // обязана остаться на лестнице, иначе экран откроется «не там».
  it("дописывает выбранный интервал, если он дальше лестницы", () => {
    const far = new Date("2026-12-08T09:00:00.000Z");
    const rows = ladderIntervals(now, 60, 4, far);
    expect(rows).toHaveLength(5);
    expect(rows[rows.length - 1].toISOString()).toBe(far.toISOString());
  });

  it("не дублирует выбранный интервал, когда он уже на лестнице", () => {
    const rows = ladderIntervals(now, 60, 4, new Date("2026-12-06T16:00:00.000Z"));
    expect(rows).toHaveLength(4);
  });
});

describe("formatInterval", () => {
  it("печатает окно поставки от и до, в UTC", () => {
    expect(formatInterval(new Date("2026-12-06T14:00:00.000Z"), 60)).toBe("14:00–15:00Z");
  });

  it("умеет шаг не в час", () => {
    expect(formatInterval(new Date("2026-12-06T14:30:00.000Z"), 15)).toBe("14:30–14:45Z");
  });

  it("не ломается на переходе через полночь", () => {
    expect(formatInterval(new Date("2026-12-06T23:00:00.000Z"), 60)).toBe("23:00–00:00Z");
  });
});
