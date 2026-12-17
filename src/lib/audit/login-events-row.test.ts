// Строка журнала входов без базы — ревью 7b (dex-53, 16.12), Б6–Б10.
//
// Здесь проверяется то, что раньше сидело в интеграционном файле и падало бы
// вместе с ним там, где базы нет: что введённая строка не пишется никогда, что
// управляющие знаки вычищаются, что сбой записи оставляет запасную строку и
// что в лог уходят только имя и код ошибки. Клиент базы подменён.

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    loginEvent: { create: vi.fn() },
    user: { findUnique: vi.fn(), update: vi.fn() },
    $transaction: vi.fn(),
  },
}));

import { prisma } from "@/lib/prisma";
import {
  LOGIN_OUTCOMES,
  NICK_NO_ACCOUNT,
  NOT_A_LOGIN,
  TALERID_OUTCOME,
  cleanText,
  describeTypedLogin,
  errorBrief,
  loginEventRow,
  recordLoginEvent,
} from "./login-events";
import { REFUSAL_WINDOW_MS, refusalDue, resetRefusalWindows } from "@/lib/account-state/session-token";

const db = prisma as unknown as {
  loginEvent: { create: ReturnType<typeof vi.fn> };
  user: { findUnique: ReturnType<typeof vi.fn> };
};

beforeEach(() => {
  db.loginEvent.create.mockReset();
  db.user.findUnique.mockReset();
});

describe("что пишется вместо введённого в поле ника", () => {
  it("ника не вводили (Taler ID, токен без ника) — пусто, а не «<не ник>»", () => {
    for (const typed of [undefined, null, 42, "", "   "]) {
      expect(describeTypedLogin(typed), String(typed)).toEqual({ login: null, loginLength: null });
    }
  });

  it("строка по правилу ников, учётки нет — пометка «вида ника» и длина, без самой строки", () => {
    expect(describeTypedLogin("Some_Nick")).toEqual({ login: NICK_NO_ACCOUNT, loginLength: 9 });
    // qwerty123 и ivan1985 проходят правило ников и бывают паролями.
    expect(describeTypedLogin("qwerty123")).toEqual({ login: NICK_NO_ACCOUNT, loginLength: 9 });
  });

  it("не ник — «<не ник>» и длина в знаках, без первых знаков", () => {
    expect(describeTypedLogin("Tr0ub4dor&3!")).toEqual({ login: NOT_A_LOGIN, loginLength: 12 });
    expect(describeTypedLogin("пароль 123")).toEqual({ login: NOT_A_LOGIN, loginLength: 10 });
    expect(describeTypedLogin("🔑🔑x")).toEqual({ login: NOT_A_LOGIN, loginLength: 3 });
  });

  it("NUL и управляющие знаки вычищаются до записи", () => {
    expect(cleanText("a\u0000b\u0007c\u009f")).toBe("abc");
    expect(describeTypedLogin("ab\u0000c")).toEqual({ login: NICK_NO_ACCOUNT, loginLength: 3 });
  });
});

describe("строка журнала", () => {
  it("известная учётка — id и снимок ника, введённой строки нет", () => {
    const row = loginEventRow({
      method: "password",
      outcome: "ok",
      userId: "u1",
      username: "ivan\u0000",
      typedLogin: "secret-typed",
      ip: null,
      userAgent: null,
    });
    expect(row).toMatchObject({ userId: "u1", username: "ivan", login: null, loginLength: null });
    expect(JSON.stringify(row)).not.toContain("secret-typed");
  });

  it("у строки нет поля под пароль, код или введённую строку", () => {
    const row = loginEventRow({
      method: "v1",
      outcome: "wrong-password",
      userId: null,
      typedLogin: "Pa55-word!",
      ip: "203.0.113.1",
      userAgent: "UA",
    });
    expect(Object.keys(row).sort()).toEqual(
      ["ip", "login", "loginLength", "method", "outcome", "userAgent", "userId", "username"].sort(),
    );
    expect(JSON.stringify(row)).not.toContain("Pa55");
  });

  it("адрес и user-agent — без управляющих знаков, user-agent не длиннее 200", () => {
    const row = loginEventRow({
      method: "password",
      outcome: "no-account",
      userId: null,
      ip: "203.0.113.\u00001",
      userAgent: `${"x".repeat(300)}\u0000`,
    });
    expect(row.ip).toBe("203.0.113.1");
    expect(row.userAgent).toHaveLength(200);
    expect(String(row.userAgent)).not.toContain("\u0000");
  });
});

describe("сбой записи", () => {
  it("упала строка — ложится запасная, без ника, снимка и user-agent", async () => {
    db.loginEvent.create.mockRejectedValueOnce(Object.assign(new Error("invalid byte sequence: Pa55"), { code: "P2010" }));
    db.loginEvent.create.mockResolvedValueOnce({});
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    await recordLoginEvent({
      method: "password",
      outcome: "no-account",
      userId: null,
      typedLogin: "Pa55-word!",
      ip: "203.0.113.9",
      userAgent: "UA",
    });
    expect(db.loginEvent.create).toHaveBeenCalledTimes(2);
    expect(db.loginEvent.create.mock.calls[1][0]).toEqual({
      data: { method: "password", outcome: "no-account", userId: null, ip: "203.0.113.9" },
    });
    // В лог — имя и код, а не текст ошибки: в нём бывают аргументы запроса (Б10).
    expect(JSON.stringify(errors.mock.calls)).not.toContain("Pa55");
    expect(JSON.stringify(errors.mock.calls)).toContain("P2010");
    errors.mockRestore();
  });

  it("errorBrief — только имя и код", () => {
    const brief = errorBrief(Object.assign(new TypeError("args: password=x"), { code: 23505 }));
    expect(brief).toEqual({ name: "TypeError", code: "23505" });
    expect(errorBrief("строка")).toEqual({ name: "string", code: null });
  });
});

describe("исходы", () => {
  it("каждый отказ Taler ID — свой исход, и он есть в списке исходов (Б8)", () => {
    for (const outcome of Object.values(TALERID_OUTCOME)) expect(LOGIN_OUTCOMES).toContain(outcome);
    expect(new Set(Object.values(TALERID_OUTCOME)).size).toBe(Object.keys(TALERID_OUTCOME).length);
    expect(LOGIN_OUTCOMES).toContain("token-refused");
  });
});

describe("поток отказов сверки (Б9)", () => {
  it("один ключ — одна строка в минуту; другой ключ — своя", () => {
    resetRefusalWindows();
    const t0 = 1_000_000;
    expect(refusalDue("u1:3:stale-token", t0)).toBe(true);
    expect(refusalDue("u1:3:stale-token", t0 + 1_000)).toBe(false);
    expect(refusalDue("u1:3:blocked", t0 + 1_000)).toBe(true);
    expect(refusalDue("u1:4:stale-token", t0 + 1_000)).toBe(true);
    expect(refusalDue("u1:3:stale-token", t0 + REFUSAL_WINDOW_MS)).toBe(true);
  });
});
