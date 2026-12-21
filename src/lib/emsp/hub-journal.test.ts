import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { FeatureClosedError } from "@/lib/exchange/gates";
import { prisma } from "@/lib/prisma";

import {
  HUB_MESSAGE_MAX_BYTES,
  HUB_MESSAGE_RETENTION_YEARS,
  capturePayload,
  recordHubMessage,
  redactSecrets,
} from "./hub-journal";

const HUB = "hub-journal-test";

const OPEN_ENV = {
  HUB_ROAMING: "open",
  EMSP_PROVIDER_ID: "SK-PWT",
  HUB_OICP_URL: "https://service.hubject.com",
  HUB_OICP_TOKEN: "secret-token",
};

async function cleanup() {
  await prisma.hubMessage.deleteMany({ where: { hubId: HUB } });
}

beforeEach(cleanup);
afterAll(cleanup);

describe("redactSecrets", () => {
  it("затирает токен хаба в заголовках и в теле, а дело оставляет", () => {
    const out = redactSecrets({
      headers: { Authorization: "Bearer abc123", "X-Request-Id": "r-1" },
      body: {
        token: "t-secret",
        data: { client_secret: "s-secret", evseId: "SK*PWT*E1" },
      },
    });

    const text = JSON.stringify(out);
    expect(text).not.toContain("abc123");
    expect(text).not.toContain("t-secret");
    expect(text).not.toContain("s-secret");
    expect(text).toContain("[redacted]");
    // Дело сообщения остаётся целиком — иначе журнал нечем разбирать.
    expect(text).toContain("SK*PWT*E1");
    expect(text).toContain("r-1");
  });

  it("знает имена секретов в любом регистре и написании", () => {
    const out = redactSecrets({
      AUTHORIZATION: "Bearer x",
      accessToken: "y",
      "api-key": "z",
      Password: "p",
      refresh_token: "r",
    }) as Record<string, unknown>;

    expect(Object.values(out)).toEqual([
      "[redacted]",
      "[redacted]",
      "[redacted]",
      "[redacted]",
      "[redacted]",
    ]);
  });

  it("не трогает значения, похожие на секрет только по виду", () => {
    const out = redactSecrets({ tariffId: "TOKEN-42", note: "Bearer" });
    expect(JSON.stringify(out)).toContain("TOKEN-42");
    expect(JSON.stringify(out)).toContain("Bearer");
  });

  it("проходит списки и вложенность", () => {
    const out = redactSecrets({
      records: [{ token: "a" }, { token: "b", evseId: "E2" }],
    });
    const text = JSON.stringify(out);
    expect(text).not.toContain('"a"');
    expect(text).not.toContain('"b"');
    expect(text).toContain("E2");
  });
});

describe("capturePayload", () => {
  it("маленькое тело кладёт целиком, без хеша среза", () => {
    const out = capturePayload({ evseId: "SK*PWT*E1", status: "AVAILABLE" });
    expect(out.truncated).toBe(false);
    expect(out.payload).toEqual({ evseId: "SK*PWT*E1", status: "AVAILABLE" });
    expect(out.bodyHash).toHaveLength(64);
    expect(out.bodyBytes).toBeGreaterThan(0);
  });

  it("пачечную выгрузку кладёт срезом с количеством и хешем полного тела", () => {
    const big = {
      records: Array.from({ length: 5000 }, (_, i) => ({
        evseId: `SK*PWT*E${i}`,
        status: "AVAILABLE",
      })),
    };

    const out = capturePayload(big);

    expect(out.truncated).toBe(true);
    expect(out.bodyHash).toHaveLength(64);
    expect(out.bodyBytes).toBeGreaterThan(HUB_MESSAGE_MAX_BYTES);
    const kept = out.payload as { truncated: unknown };
    expect(JSON.stringify(out.payload).length).toBeLessThanOrEqual(
      HUB_MESSAGE_MAX_BYTES + 1024,
    );
    expect(kept.truncated).toMatchObject({ itemsTotal: 5000 });
  });

  it("у разных тел разный хеш, у одинаковых — один", () => {
    const a = capturePayload({ a: 1 });
    const b = capturePayload({ a: 1 });
    const c = capturePayload({ a: 2 });
    expect(a.bodyHash).toBe(b.bodyHash);
    expect(a.bodyHash).not.toBe(c.bodyHash);
  });

  it("считает хеш по телу с затёртыми секретами, а не по исходному", () => {
    // Иначе хеш сам по себе выдаёт секрет перебором.
    const withSecret = capturePayload({ token: "s1", evseId: "E1" });
    const other = capturePayload({ token: "s2", evseId: "E1" });
    expect(withSecret.bodyHash).toBe(other.bodyHash);
  });
});

describe("recordHubMessage", () => {
  it("при закрытом гейте не пишет ничего", async () => {
    await expect(
      recordHubMessage(
        {
          hubId: HUB,
          direction: "IN",
          module: "CDRs",
          action: "post",
          body: {},
        },
        {},
      ),
    ).rejects.toBeInstanceOf(FeatureClosedError);

    expect(await prisma.hubMessage.count({ where: { hubId: HUB } })).toBe(0);
  });

  it("пишет строку со сроком хранения в десять лет", async () => {
    const before = Date.now();
    const row = await recordHubMessage(
      {
        hubId: HUB,
        direction: "OUT",
        module: "Commands",
        action: "StartSession",
        correlationId: "s-1",
        partyKey: "SK-ABC",
        httpStatus: 202,
        headers: { Authorization: "Bearer abc123" },
        body: { sessionId: "s-1" },
      },
      OPEN_ENV,
    );

    expect(row.ok).toBe(true);
    expect(JSON.stringify(row.payload)).not.toContain("abc123");

    const tenYears = new Date(before);
    tenYears.setUTCFullYear(tenYears.getUTCFullYear() + HUB_MESSAGE_RETENTION_YEARS);
    expect(row.retainUntil.getTime()).toBeGreaterThanOrEqual(tenYears.getTime() - 5_000);
  });

  it("неудачный обмен пишется тоже — с кодом и ошибкой", async () => {
    const row = await recordHubMessage(
      {
        hubId: HUB,
        direction: "OUT",
        module: "Sessions",
        action: "get",
        httpStatus: 503,
        ok: false,
        error: "hub unavailable",
        body: null,
      },
      OPEN_ENV,
    );

    expect(row.ok).toBe(false);
    expect(row.httpStatus).toBe(503);
    expect(row.error).toBe("hub unavailable");
  });
  it("о потоковой выгрузке пишет хеш и байты принятого, а тело — срезом", async () => {
    const row = await recordHubMessage(
      {
        hubId: HUB,
        direction: "IN",
        module: "Locations",
        action: "pullEvseData",
        httpStatus: 200,
        ok: true,
        body: { envelope: { EvseData: { OperatorEvseData: [] } }, sample: [], records: 400_000 },
        rawHash: "a".repeat(64),
        rawBytes: 261_000_000,
      },
      OPEN_ENV,
    );

    expect(row.bodyHash).toBe("a".repeat(64));
    expect(row.bodyBytes).toBe(261_000_000);
    // Строка обязана признаться, что тела в ней нет: в `payload` конверт и
    // образец, а каталог в 249 МиБ никто не держал.
    expect(row.truncated).toBe(true);
    expect(JSON.stringify(row.payload)).toContain("400000");
  });

  it("обычный обмен от этого не изменился: хеш считается по затёртому телу", async () => {
    const row = await recordHubMessage(
      {
        hubId: HUB,
        direction: "IN",
        module: "Sessions",
        action: "get",
        body: { token: "t-secret", sessionId: "s-1" },
      },
      OPEN_ENV,
    );

    const expected = capturePayload({ headers: null, body: { token: "t-secret", sessionId: "s-1" } });
    expect(row.bodyHash).toBe(expected.bodyHash);
    expect(row.truncated).toBe(false);
  });
});
