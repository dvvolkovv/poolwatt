// Доступ оракула — поручение 2026-12-15, раздел 5.0. Четыре случая из
// поручения плюс два: заголовок nginx бывает двух видов, а закрытый гейт
// отвечает 503 раньше токена.

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { checkOracleRequest } from "./oracle-auth";

const TOKEN = "f".repeat(64);
const OTHER = "e".repeat(64); // та же длина, другой токен
const ENV = {
  PLWT_HOLDS: "open",
  PLWT_STATION_ADDRESS: "tr5AbcStationAddressSS58",
  PLWT_ORACLE_TOKEN_SHA256: createHash("sha256").update(TOKEN).digest("hex"),
};

const bearer = (token: string) => new Headers({ authorization: `Bearer ${token}` });

describe("checkOracleRequest", () => {
  it("снаружи через nginx — 403 даже с верным токеном", () => {
    const headers = bearer(TOKEN);
    headers.set("x-forwarded-for", "203.0.113.7");
    expect(checkOracleRequest(headers, ENV)).toMatchObject({ ok: false, status: 403 });
  });

  it("X-Real-IP — тоже 403: его ставит тот же nginx", () => {
    const headers = bearer(TOKEN);
    headers.set("x-real-ip", "203.0.113.7");
    expect(checkOracleRequest(headers, ENV)).toMatchObject({ ok: false, status: 403 });
  });

  it("пустой X-Forwarded-For — всё равно 403: заголовок есть, значит прокси был", () => {
    const headers = bearer(TOKEN);
    headers.set("x-forwarded-for", "");
    expect(checkOracleRequest(headers, ENV)).toMatchObject({ ok: false, status: 403 });
  });

  it("локально без токена — 401", () => {
    expect(checkOracleRequest(new Headers(), ENV)).toMatchObject({ ok: false, status: 401 });
  });

  it("неверный токен той же длины — 401", () => {
    expect(checkOracleRequest(bearer(OTHER), ENV)).toMatchObject({ ok: false, status: 401 });
  });

  it("верный токен локально — пропускает", () => {
    expect(checkOracleRequest(bearer(TOKEN), ENV)).toEqual({ ok: true });
  });

  it("закрытый гейт — 503, и это решается раньше токена", () => {
    expect(checkOracleRequest(bearer(TOKEN), {})).toMatchObject({ ok: false, status: 503 });
    expect(checkOracleRequest(new Headers(), {})).toMatchObject({ ok: false, status: 503 });
  });

  it("но заголовок nginx сильнее закрытого гейта: снаружи — 403, а не 503", () => {
    const headers = new Headers({ "x-forwarded-for": "203.0.113.7" });
    expect(checkOracleRequest(headers, {})).toMatchObject({ ok: false, status: 403 });
  });

  it("испорченный хеш в окружении не открывает дверь", () => {
    const env = { ...ENV, PLWT_ORACLE_TOKEN_SHA256: "не-hex" };
    expect(checkOracleRequest(bearer(TOKEN), env)).toMatchObject({ ok: false, status: 401 });
  });

  it("схема обязательна: голый токен без Bearer — 401", () => {
    const headers = new Headers({ authorization: ENV.PLWT_ORACLE_TOKEN_SHA256 });
    expect(checkOracleRequest(headers, ENV)).toMatchObject({ ok: false, status: 401 });
  });
});
