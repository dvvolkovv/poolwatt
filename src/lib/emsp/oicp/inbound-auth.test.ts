import { describe, expect, it } from "vitest";

import { HUB_INBOUND_KEY_MIN, checkHubInboundKey } from "./inbound-auth";

const KEY = "k".repeat(HUB_INBOUND_KEY_MIN);

const OPEN = {
  HUB_ROAMING: "open",
  EMSP_PROVIDER_ID: "SK-PWT",
  HUB_OICP_URL: "https://service.hubject.com",
  HUB_OICP_TOKEN: "secret-token",
  HUB_INBOUND_KEY: KEY,
};

describe("подлинность входящего адреса хаба", () => {
  it("без настроенного ключа двери нет вовсе: 404", () => {
    const verdict = checkHubInboundKey(KEY, { ...OPEN, HUB_INBOUND_KEY: undefined });
    expect(verdict).toMatchObject({ ok: false, status: 404 });
  });

  it("короткий ключ в настройке дверью не считается: 404", () => {
    const short = "k".repeat(HUB_INBOUND_KEY_MIN - 1);
    expect(checkHubInboundKey(short, { ...OPEN, HUB_INBOUND_KEY: short })).toMatchObject({
      ok: false,
      status: 404,
    });
  });

  it("не тот ключ — 404, а не 401: адрес не подтверждает, что он есть", () => {
    expect(checkHubInboundKey("x".repeat(HUB_INBOUND_KEY_MIN), OPEN)).toMatchObject({
      ok: false,
      status: 404,
    });
  });

  it("ключ другой длины сверку не ломает", () => {
    expect(checkHubInboundKey("x", OPEN)).toMatchObject({ ok: false, status: 404 });
    expect(checkHubInboundKey("x".repeat(500), OPEN)).toMatchObject({ ok: false, status: 404 });
    expect(checkHubInboundKey("", OPEN)).toMatchObject({ ok: false, status: 404 });
  });

  it("тот ключ при закрытом гейте — 503: разговора с хабом нет вовсе", () => {
    const verdict = checkHubInboundKey(KEY, { ...OPEN, HUB_ROAMING: "closed" });
    expect(verdict).toMatchObject({ ok: false, status: 503 });
  });

  it("ключ сверяется раньше гейта: при закрытом гейте чужой ключ всё равно 404", () => {
    const verdict = checkHubInboundKey("x".repeat(HUB_INBOUND_KEY_MIN), {
      ...OPEN,
      HUB_ROAMING: "closed",
    });
    expect(verdict).toMatchObject({ ok: false, status: 404 });
  });

  it("тот ключ при открытом гейте — проход", () => {
    expect(checkHubInboundKey(KEY, OPEN)).toEqual({ ok: true });
  });

  it("ключ сверяется целиком, а не началом", () => {
    expect(checkHubInboundKey(KEY.slice(0, -1), OPEN)).toMatchObject({ ok: false, status: 404 });
    expect(checkHubInboundKey(`${KEY}x`, OPEN)).toMatchObject({ ok: false, status: 404 });
  });
});
