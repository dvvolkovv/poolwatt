import { describe, it, expect } from "vitest";
import {
  codeAt,
  decodeBase32,
  generateSecret,
  otpauthUrl,
  stepFor,
  STEP_SECONDS,
  verifyTotp,
} from "./totp";

// RFC 6238, appendix B: the seed is the ASCII string "12345678901234567890",
// which is this in base32. The published codes are eight digits; a six-digit
// code is their last six, because both come from the same truncation.
const RFC_SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

describe("codeAt — RFC 6238 vectors", () => {
  const vectors: [number, string][] = [
    [59, "287082"],
    [1111111109, "081804"],
    [1111111111, "050471"],
    [1234567890, "005924"],
    [2000000000, "279037"],
    [20000000000, "353130"],
  ];

  for (const [unixSeconds, expected] of vectors) {
    it(`T=${unixSeconds} → ${expected}`, () => {
      expect(codeAt(RFC_SECRET, Math.floor(unixSeconds / STEP_SECONDS))).toBe(expected);
    });
  }
});

describe("decodeBase32", () => {
  it("читает секрет RFC обратно в его ASCII-семя", () => {
    expect(decodeBase32(RFC_SECRET).toString("utf8")).toBe("12345678901234567890");
  });

  it("не спотыкается о пробелы и строчные буквы, как их пишет человек", () => {
    expect(decodeBase32("gezd gnbv gy3t qojq GEZDGNBVGY3TQOJQ")).toEqual(
      decodeBase32(RFC_SECRET),
    );
  });

  it("отказывает на символе вне алфавита", () => {
    expect(() => decodeBase32("GEZD!NBV")).toThrow();
  });
});

describe("generateSecret", () => {
  it("даёт 32 знака base32 — это 20 байт, как у RFC", () => {
    const secret = generateSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(decodeBase32(secret)).toHaveLength(20);
  });

  it("каждый раз другой", () => {
    expect(generateSecret()).not.toBe(generateSecret());
  });
});

describe("verifyTotp", () => {
  const now = 1111111109_000;
  const step = stepFor(now);

  it("принимает код этого шага и возвращает его номер", () => {
    expect(verifyTotp(RFC_SECRET, codeAt(RFC_SECRET, step), { now })).toBe(step);
  });

  it("прощает один шаг расхождения часов в обе стороны", () => {
    expect(verifyTotp(RFC_SECRET, codeAt(RFC_SECRET, step - 1), { now })).toBe(step - 1);
    expect(verifyTotp(RFC_SECRET, codeAt(RFC_SECRET, step + 1), { now })).toBe(step + 1);
  });

  it("не принимает код двух шагов назад", () => {
    expect(verifyTotp(RFC_SECRET, codeAt(RFC_SECRET, step - 2), { now })).toBeNull();
  });

  // Код живёт 30 секунд, и за эти секунды он не должен сработать дважды:
  // подсмотренная форма, повтор запроса, кнопка «назад».
  it("не принимает код, который уже приняли", () => {
    const code = codeAt(RFC_SECRET, step);
    expect(verifyTotp(RFC_SECRET, code, { now, lastStep: step })).toBeNull();
  });

  it("принимает следующий код после уже принятого", () => {
    expect(
      verifyTotp(RFC_SECRET, codeAt(RFC_SECRET, step + 1), { now, lastStep: step }),
    ).toBe(step + 1);
  });

  it("отказывает на чужом секрете", () => {
    expect(verifyTotp(generateSecret(), codeAt(RFC_SECRET, step), { now })).toBeNull();
  });

  it("отказывает на мусоре вместо кода", () => {
    for (const code of ["", "12345", "1234567", "abcdef", "12 34 56"]) {
      expect(verifyTotp(RFC_SECRET, code, { now })).toBeNull();
    }
  });
});

describe("otpauthUrl", () => {
  it("собирает ссылку, которую читает любое приложение-аутентификатор", () => {
    const url = new URL(
      otpauthUrl({ secret: RFC_SECRET, account: "anna@example.com", issuer: "Poolwatt" }),
    );
    expect(url.protocol).toBe("otpauth:");
    expect(url.host).toBe("totp");
    // Метка кодируется процентами — так её и ждёт приложение-аутентификатор.
    expect(decodeURIComponent(url.pathname)).toBe("/Poolwatt:anna@example.com");
    expect(url.searchParams.get("secret")).toBe(RFC_SECRET);
    expect(url.searchParams.get("issuer")).toBe("Poolwatt");
    expect(url.searchParams.get("digits")).toBe("6");
    expect(url.searchParams.get("period")).toBe("30");
    expect(url.searchParams.get("algorithm")).toBe("SHA1");
  });
});
