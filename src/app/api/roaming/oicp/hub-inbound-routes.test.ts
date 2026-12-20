// Три входящих маршрута хаба — обвязка: подлинность, порядок отказов и запись
// в журнал. Сам разбор сообщений проверяют `inbound.test.ts` и
// `inbound-store.test.ts`; здесь — дверь.
//
// Журнал подменён нарочно: проверяется, что в него зовут и с чем, а не как он
// пишет в базу. Заодно это держит файл чистым — базы он не касается.

import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

type Written = Record<string, unknown>;

const { recordHubMessage } = vi.hoisted(() => ({
  recordHubMessage: vi.fn(async (input: Record<string, unknown>) => input as never),
}));
vi.mock("@/lib/emsp/hub-journal", () => ({ recordHubMessage }));

import { POST as authorizeStart } from "./[key]/authorize-start/route";
import { POST as chargeDetailRecord } from "./[key]/charge-detail-record/route";
import { POST as chargingNotification } from "./[key]/charging-notification/route";

const KEY = "k".repeat(32);

const OPEN = {
  HUB_ROAMING: "open",
  EMSP_PROVIDER_ID: "SK-PWT",
  HUB_OICP_URL: "https://service.hubject.com",
  HUB_OICP_TOKEN: "secret-token",
  HUB_INBOUND_KEY: KEY,
};

function request(body: unknown, key = KEY): NextRequest {
  return new NextRequest(`https://poolwatt.com/api/roaming/oicp/${key}/authorize-start`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "user-agent": "Hubject/2.3",
      // Два заголовка, которым в журнале на десять лет делать нечего.
      authorization: "Bearer not-a-real-token",
      "x-forwarded-for": "203.0.113.7",
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

const params = (key = KEY) => ({ params: Promise.resolve({ key }) });

beforeEach(() => {
  recordHubMessage.mockClear();
  for (const [name, value] of Object.entries(OPEN)) vi.stubEnv(name, value);
});

describe("дверь входящего адреса", () => {
  it("не тот ключ — 404 без тела и без строки в журнале", async () => {
    const wrong = "x".repeat(32);
    const response = await chargingNotification(request({}, wrong), params(wrong));

    expect(response.status).toBe(404);
    expect(await response.text()).toBe("Not found");
    expect(recordHubMessage).not.toHaveBeenCalled();
  });

  it("ключ не задан вовсе — те же 404 у всех трёх маршрутов", async () => {
    vi.stubEnv("HUB_INBOUND_KEY", "");
    for (const route of [chargingNotification, chargeDetailRecord, authorizeStart]) {
      const response = await route(request({}), params());
      expect(response.status).toBe(404);
    }
  });

  it("тот ключ при закрытом гейте — 503, а не 404: дверь есть, разговора нет", async () => {
    vi.stubEnv("HUB_ROAMING", "closed");
    const response = await chargeDetailRecord(request({}), params());

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: expect.stringContaining("хаб") });
    expect(recordHubMessage).not.toHaveBeenCalled();
  });

  it("тело не JSON — 200 с Result: false, а не 400: иначе хаб повторяет вечно", async () => {
    const response = await chargingNotification(request("{не json"), params());

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      Result: false,
      StatusCode: { Code: "022" },
    });
    expect(recordHubMessage).toHaveBeenCalledTimes(1);
    expect((recordHubMessage.mock.calls[0]![0] as Written)).toMatchObject({
      direction: "IN",
      module: "Sessions",
      ok: false,
    });
  });

  it("тело не объект, а список — тот же отказ в данных", async () => {
    const response = await chargeDetailRecord(request([1, 2, 3]), params());
    expect(await response.json()).toMatchObject({ Result: false });
  });

  it("авторизация по карте отвечает 200 и NotAuthorized", async () => {
    const response = await authorizeStart(
      request({
        EvseID: "SK*ABC*E1001",
        SessionID: "f9a1c0de-0000-4000-8000-000000000001",
        Identification: { RFIDMifareFamilyIdentification: { UID: "04A1B2C3D4E5F6" } },
      }),
      params(),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      AuthorizationStatus: "NotAuthorized",
      ProviderID: "SK-PWT",
      StatusCode: { Code: "102" },
    });
    expect((recordHubMessage.mock.calls[0]![0] as Written)).toMatchObject({
      module: "Authorization",
      action: "authorizeStart",
      correlationId: "f9a1c0de-0000-4000-8000-000000000001",
      ok: false,
    });
  });

  it("ключ из адреса в журнал не попадает ни одним полем", async () => {
    await authorizeStart(
      request({ EvseID: "SK*ABC*E1001", Identification: {} }),
      params(),
    );

    const written = JSON.stringify((recordHubMessage.mock.calls[0]![0] as Written));
    expect(written).not.toContain(KEY);
  });

  it("в журнал идут только отобранные заголовки", async () => {
    await authorizeStart(request({ EvseID: "E", Identification: {} }), params());
    const headers = (recordHubMessage.mock.calls[0]![0] as Written).headers as Record<
      string,
      string
    >;
    expect(Object.keys(headers).sort()).toEqual(["content-type", "user-agent"]);
    // Журнал живёт десять лет: чужой токен и адрес клиента в нём не хранятся.
    expect(JSON.stringify(headers)).not.toContain("not-a-real-token");
    expect(JSON.stringify(headers)).not.toContain("203.0.113.7");
  });
});
