// Код сессии, её ссылка в сети и QR для кошелька — поручение 2026-12-15, р. 2.

import { describe, expect, it } from "vitest";
import { SESSION_CODE_LENGTH, newSessionCode, plwtQr, sessionRef } from "./session-ref";

describe("sessionRef", () => {
  // Векторы команды Trientes. Если они разойдутся, кошелёк водителя не узнает
  // удержание, которое оракул принёс сайту, — а это вся оплата целиком.
  it("совпадает с векторами команды Trientes", () => {
    expect(sessionRef("A7K2-0915")).toBe(
      "0x7771c093a29b7644724474084f0a8c61687adeb126a74976964ac57e65f0401f",
    );
    expect(sessionRef("rehearsal-1")).toBe(
      "0x4cabbc8d5b3d59b5202dfd404861bb4ad2ef0c4d06c74bc6d27f3166620f5e26",
    );
  });

  it("это blake2b-256 в hex с 0x", () => {
    expect(sessionRef(newSessionCode())).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it("разные коды — разные ссылки", () => {
    expect(sessionRef("aaa")).not.toBe(sessionRef("aab"));
  });
});

describe("newSessionCode", () => {
  it("16 знаков [A-Za-z0-9]", () => {
    for (let i = 0; i < 50; i += 1) {
      expect(newSessionCode()).toMatch(
        new RegExp(`^[A-Za-z0-9]{${SESSION_CODE_LENGTH}}$`),
      );
    }
  });

  it("не повторяется", () => {
    const seen = new Set(Array.from({ length: 200 }, () => newSessionCode()));
    expect(seen.size).toBe(200);
  });
});

describe("plwtQr", () => {
  it("ровно четыре параметра в порядке поручения", () => {
    expect(plwtQr({ station: "tr5Abc", code: "A7K20915abcdefgh", kwh: 20 })).toBe(
      "trientes:plwt?instance=1&station=tr5Abc&session=A7K20915abcdefgh&kwh=20",
    );
  });

  it("кВт·ч до трёх знаков, без хвостовых нулей", () => {
    expect(plwtQr({ station: "tr1", code: "c", kwh: 2.5 })).toContain("kwh=2.5");
    expect(plwtQr({ station: "tr1", code: "c", kwh: 2.125 })).toContain("kwh=2.125");
    expect(plwtQr({ station: "tr1", code: "c", kwh: 2.0 })).toContain("kwh=2");
  });

  it("больше трёх знаков в кВт·ч не бывает", () => {
    expect(() => plwtQr({ station: "tr1", code: "c", kwh: 2.1255 })).toThrow();
  });

  it("без адреса станции QR не собирается", () => {
    expect(() => plwtQr({ station: "", code: "c", kwh: 2 })).toThrow();
  });
});
