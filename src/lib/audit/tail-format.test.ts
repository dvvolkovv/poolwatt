// Вывод `scripts/audit-tail.ts` — ред. 7 §4: логины тремя знаками, адреса
// маской /24, ничего секретного.

import { describe, expect, it } from "vitest";
import { formatActionLine, formatLoginLine, maskActor, maskAddress, maskLogin } from "./tail-format";

const at = new Date("2026-12-16T12:00:00Z");

describe("маски", () => {
  it("логин — три знака", () => {
    expect(maskLogin("biofarm_sk")).toBe("bio***");
    expect(maskLogin("ab")).toBe("***");
    expect(maskLogin(null)).toBe("—");
  });

  it("адрес — /24, у IPv6 — /48", () => {
    expect(maskAddress("203.0.113.57")).toBe("203.0.113.0/24");
    expect(maskAddress("2001:db8:1:2::5")).toBe("2001:db8:1::/48");
    expect(maskAddress(null)).toBe("—");
  });

  it("скрипт подписан как есть, учётка — маской ника", () => {
    const names = new Map([["cuser1", "binance_ops"]]);
    expect(maskActor("script:grant-admin@dv", names)).toBe("script:grant-admin@dv");
    expect(maskActor("cuser1", names)).toBe("bin***");
  });
});

describe("строки", () => {
  it("строка входа не несёт ни полного ника, ни полного адреса", () => {
    const line = formatLoginLine({ at, username: "biofarm_sk", login: null, method: "password", outcome: "ok", ip: "203.0.113.57" });
    expect(line).toContain("bio***");
    expect(line).toContain("203.0.113.0/24");
    expect(line).not.toContain("biofarm");
    expect(line).not.toContain(".57");
  });

  it("«<вид ника>» печатается как есть — ника в строке и нет (ревью 7b, Б7)", () => {
    const line = formatLoginLine({ at, username: null, login: "<вид ника>", method: "password", outcome: "no-account", ip: null });
    expect(line).toContain("<вид ника>");
  });

  it("«<не ник>» печатается как есть, без трёх знаков", () => {
    const line = formatLoginLine({ at, username: null, login: "<не ник>", method: "v1", outcome: "no-account", ip: null });
    expect(line).toContain("<не ник>");
  });

  it("строка действия — без «до» и «после»", () => {
    const line = formatActionLine(
      { at, source: "admin", actor: "script:block-account@dv", action: "user.blocked", targetType: "User", ip: null },
      new Map(),
    );
    expect(line).toContain("user.blocked");
    expect(line).not.toMatch(/\{|\}/);
  });
});
