import { describe, expect, it } from "vitest";
import {
  availabilityEtag,
  MAX_IDS,
  parseIds,
  rollUp,
  type PointAvailability,
} from "./availability-snapshot";

describe("rollUp", () => {
  it("свободный разъём делает пункт свободным", () => {
    expect(rollUp(["BUSY", "FREE", "OUT_OF_SERVICE"])).toBe("FREE");
  });

  it("без свободных берёт лучшее из оставшихся", () => {
    expect(rollUp(["BUSY", "OUT_OF_SERVICE"])).toBe("BUSY");
    expect(rollUp(["OUT_OF_SERVICE"])).toBe("OUT_OF_SERVICE");
  });

  it("пункт без разъёмов ничего о себе не знает", () => {
    expect(rollUp([])).toBe("UNKNOWN");
  });
});

describe("parseIds", () => {
  it("разбирает список через запятую", () => {
    expect(parseIds("a,b,c")).toEqual(["a", "b", "c"]);
  });

  it("убирает пустые, пробелы и повторы", () => {
    expect(parseIds(" a , ,b,a ")).toEqual(["a", "b"]);
  });

  it("пустой адрес — пустой список, а не падение", () => {
    expect(parseIds(null)).toEqual([]);
    expect(parseIds("")).toEqual([]);
  });

  it("длинный список обрезается: больше одного экрана не нужно", () => {
    const many = Array.from({ length: MAX_IDS + 50 }, (_, i) => `p${i}`).join(",");
    expect(parseIds(many)).toHaveLength(MAX_IDS);
  });
});

describe("availabilityEtag", () => {
  const a: PointAvailability = {
    availability: "FREE",
    free: 2,
    total: 4,
    lastSeenAt: "2026-12-02T10:00:00.000Z",
  };

  it("одинаковая занятость — одинаковый отпечаток", () => {
    expect(availabilityEtag({ x: a })).toBe(availabilityEtag({ x: { ...a } }));
  });

  it("порядок ключей на отпечаток не влияет", () => {
    const b = { ...a, availability: "BUSY", free: 0 };
    expect(availabilityEtag({ x: a, y: b })).toBe(availabilityEtag({ y: b, x: a }));
  });

  it("освободившийся разъём меняет отпечаток", () => {
    expect(availabilityEtag({ x: a })).not.toBe(
      availabilityEtag({ x: { ...a, free: 3 } }),
    );
  });

  it("отпечаток — кавычки вокруг значения, как требует HTTP", () => {
    expect(availabilityEtag({ x: a })).toMatch(/^"[A-Za-z0-9_-]+"$/);
  });
});
