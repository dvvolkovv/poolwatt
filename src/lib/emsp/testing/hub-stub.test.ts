// Подставной узел хаба — задача 1.2.3 этапа 1.
//
// Главное, что здесь сторожится, — не ответы узла, а способ подключения:
// адресный сторож `endpoints.ts` остаётся нетронутым, узел подставляется
// подменой `fetch`, а `HUB_OICP_URL` указывает на настоящий испытательный узел
// Hubject. Ослабить сторож ради пробы значило бы открыть опечатке в адресе
// дорогу к контрактам водителей.

import { describe, expect, it, vi } from "vitest";

import { readAcknowledgement } from "../oicp/commands";
import { postToHub } from "../oicp/client";
import { evseDataRecordsOf, evseStatusRecordsOf, pricingProductDataOf } from "../oicp/envelope";
import { OICP_MODULES } from "../oicp/endpoints";

import { createHubStub, stubFetch } from "./hub-stub";

const ENV = {
  HUB_ROAMING: "open",
  EMSP_PROVIDER_ID: "SK-PWT",
  HUB_OICP_URL: "https://service-qa.hubject.com",
  HUB_OICP_TOKEN: "stub",
};

type Endpoint = Parameters<ReturnType<typeof createHubStub>["handle"]>[0];

function callOf(endpoint: Endpoint) {
  return {
    hubId: "load-probe",
    module: "Locations",
    action: endpoint,
    endpoint,
    body: { ProviderID: "SK-PWT" },
  } as const;
}

describe("подставной узел", () => {
  it("отвечает на все семь адресов протокола", () => {
    const stub = createHubStub({ plan: { evses: 3 } });
    for (const endpoint of OICP_MODULES) {
      const answer = stub.handle(endpoint, {});
      expect(answer.httpStatus).toBe(200);
      expect(answer.body).toBeTypeOf("object");
    }
  });

  it("тела выгрузок разбираются настоящим разбором конверта", () => {
    const stub = createHubStub({ plan: { evses: 4, operators: 2 } });
    expect(evseDataRecordsOf(stub.handle("pullEvseData", {}).body)).toHaveLength(4);
    expect(evseStatusRecordsOf(stub.handle("pullEvseStatus", {}).body)).toHaveLength(4);
    expect(pricingProductDataOf(stub.handle("pullPricingProductData", {}).body)).toHaveLength(2);
  });

  it("на команду отвечает согласием, которое транспорт читает как согласие", () => {
    const stub = createHubStub();
    const answer = stub.handle("authorizeRemoteStart", { SessionID: "s-1" });
    const read = readAcknowledgement(answer.body as Record<string, never>);
    expect(read.accepted).toBe(true);
    // Ответ хаба никогда не означает «зарядка пошла».
    expect(read.charging).toBe(false);
  });

  it("по заказу отвечает отказом протокола, а не ошибкой HTTP", () => {
    const stub = createHubStub({ behaviour: { authorizeRemoteStart: { kind: "refusal", code: "202" } } });
    const answer = stub.handle("authorizeRemoteStart", {});
    expect(answer.httpStatus).toBe(200);
    expect(readAcknowledgement(answer.body as Record<string, never>).code).toBe("202");
  });

  it("помнит каждый обмен — по нему проба считает отправленное", () => {
    const stub = createHubStub();
    stub.handle("pullEvseData", { a: 1 });
    stub.handle("pullEvseStatus", { b: 2 });
    expect(stub.exchanges.map((e) => e.module)).toEqual(["pullEvseData", "pullEvseStatus"]);
  });
});

describe("подмена fetch", () => {
  it("отвечает на тот самый адрес, который строит боевой endpointFor", async () => {
    const stub = createHubStub({ plan: { evses: 2 } });
    const record = vi.fn();

    const response = await postToHub(callOf("pullEvseData"), ENV, {
      fetch: stubFetch(stub, ENV),
      record,
    });

    expect(response.httpStatus).toBe(200);
    expect(evseDataRecordsOf(response.body)).toHaveLength(2);
    expect(stub.exchanges[0].url).toContain("service-qa.hubject.com");
  });

  it("пишет обе строки журнала — отправленное и полученное", async () => {
    const stub = createHubStub();
    const record = vi.fn();
    await postToHub(callOf("pullEvseStatus"), ENV, { fetch: stubFetch(stub, ENV), record });

    expect(record.mock.calls.map((call) => call[0].direction)).toEqual(["OUT", "IN"]);
    expect(record.mock.calls[1][0].ok).toBe(true);
  });

  it("на чужой адрес не отвечает вовсе: узел не прикидывается интернетом", async () => {
    const stub = createHubStub();
    await expect(stubFetch(stub, ENV)("https://example.com/api")).rejects.toThrow(/не адрес хаба/);
  });

  it("мусор вместо JSON транспорт читает как отказ, а не как пустой ответ", async () => {
    const stub = createHubStub({ behaviour: { pullEvseData: { kind: "garbage" } } });
    const record = vi.fn();

    await expect(
      postToHub(callOf("pullEvseData"), ENV, { fetch: stubFetch(stub, ENV), record }),
    ).rejects.toThrow();
    expect(record.mock.calls[1][0].ok).toBe(false);
    expect(record.mock.calls[1][0].error).toContain("не в JSON");
  });

  it("молчание узла обрывается по сроку вызывающего, а не висит вечно", async () => {
    const stub = createHubStub({ behaviour: { pullEvseData: { kind: "silence" } } });
    const record = vi.fn();

    await expect(
      postToHub({ ...callOf("pullEvseData"), timeoutMs: 20, retries: 0 }, ENV, {
        fetch: stubFetch(stub, ENV),
        record,
      }),
    ).rejects.toThrow();
  });

  it("закрытый гейт узлом не обходится: разговора с хабом нет вовсе", async () => {
    const stub = createHubStub();
    await expect(
      postToHub(callOf("pullEvseData"), { ...ENV, HUB_ROAMING: "closed" }, {
        fetch: stubFetch(stub, ENV),
        record: vi.fn(),
      }),
    ).rejects.toThrow(/Роуминг через хаб не подключён/);
  });
});
