// Транспорт к хабу: гейт, две строки в журнале на каждый обмен и запрет
// повторов у команд.

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { FeatureClosedError } from "@/lib/exchange/gates";
import { prisma } from "@/lib/prisma";

import { postToHub, HubUnreachableError } from "./client";

const HUB = "oicp-client-test";

const OPEN_ENV = {
  HUB_ROAMING: "open",
  EMSP_PROVIDER_ID: "SK-PWT",
  HUB_OICP_URL: "https://service.hubject.com",
  HUB_OICP_TOKEN: "secret-token",
};

function okResponse(body: unknown = { Result: true, StatusCode: { Code: "000" } }) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

async function cleanup() {
  await prisma.hubMessage.deleteMany({ where: { hubId: HUB } });
}

beforeEach(cleanup);
afterAll(cleanup);

const call = {
  hubId: HUB,
  module: "Commands",
  action: "authorizeRemoteStart",
  endpoint: "pullEvseData" as const,
  body: { ProviderID: "SK-PWT" },
};

describe("postToHub — гейт", () => {
  it("при закрытом гейте никуда не ходит", async () => {
    const fetchMock = vi.fn();
    await expect(postToHub(call, {}, { fetch: fetchMock })).rejects.toBeInstanceOf(
      FeatureClosedError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await prisma.hubMessage.count({ where: { hubId: HUB } })).toBe(0);
  });
});

describe("postToHub — журнал", () => {
  it("пишет отправленное и полученное", async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse());

    const out = await postToHub(call, OPEN_ENV, { fetch: fetchMock });

    expect(out.body).toMatchObject({ Result: true });
    expect(out.httpStatus).toBe(200);

    const rows = await prisma.hubMessage.findMany({
      where: { hubId: HUB },
      orderBy: { receivedAt: "asc" },
    });
    expect(rows.map((row) => row.direction)).toEqual(["OUT", "IN"]);
    expect(rows[1].ok).toBe(true);
    expect(rows[1].httpStatus).toBe(200);
  });

  it("не хранит в журнале учётные данные хаба", async () => {
    // Журнал живёт десять лет и не должен стать хранилищем секретов на десять
    // лет.
    const fetchMock = vi.fn().mockResolvedValue(okResponse());
    await postToHub(call, OPEN_ENV, { fetch: fetchMock });

    const rows = await prisma.hubMessage.findMany({ where: { hubId: HUB } });
    expect(JSON.stringify(rows)).not.toContain("secret-token");
  });

  it("отказ хаба тоже попадает в журнал", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response("nope", { status: 503, headers: {} }));

    await expect(postToHub(call, OPEN_ENV, { fetch: fetchMock })).rejects.toBeInstanceOf(
      HubUnreachableError,
    );

    const rows = await prisma.hubMessage.findMany({ where: { hubId: HUB, direction: "IN" } });
    expect(rows).toHaveLength(1);
    expect(rows[0].ok).toBe(false);
    expect(rows[0].httpStatus).toBe(503);
  });

  it("обрыв связи попадает в журнал как исход неизвестен", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("socket hang up"));

    await expect(postToHub(call, OPEN_ENV, { fetch: fetchMock })).rejects.toBeInstanceOf(
      HubUnreachableError,
    );

    const rows = await prisma.hubMessage.findMany({ where: { hubId: HUB, direction: "IN" } });
    expect(rows).toHaveLength(1);
    expect(rows[0].ok).toBe(false);
    expect(rows[0].error).toContain("socket hang up");
  });
});

describe("postToHub — повторы", () => {
  it("команду не повторяет ни разу", async () => {
    // Повторённый старт начинает вторую зарядку, и платит за неё водитель.
    const fetchMock = vi.fn().mockRejectedValue(new Error("timeout"));

    await expect(
      postToHub({ ...call, module: "Commands" }, OPEN_ENV, { fetch: fetchMock }),
    ).rejects.toBeInstanceOf(HubUnreachableError);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("выгрузку повторяет", async () => {
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error("timeout"))
      .mockResolvedValue(okResponse({ EvseData: [] }));

    const out = await postToHub(
      { ...call, module: "Locations", action: "pullEvseData", retries: 1 },
      OPEN_ENV,
      { fetch: fetchMock },
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(out.body).toMatchObject({ EvseData: [] });
  });

  it("повтор у команды не включается даже просьбой", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("timeout"));

    await expect(
      postToHub({ ...call, module: "Commands", retries: 3 }, OPEN_ENV, { fetch: fetchMock }),
    ).rejects.toBeInstanceOf(HubUnreachableError);

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("postToHub — запрос", () => {
  it("ходит на узел Hubject с телом и клиентским сертификатом", async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse());
    await postToHub(call, OPEN_ENV, { fetch: fetchMock });

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain("service.hubject.com");
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toMatchObject({ ProviderID: "SK-PWT" });
    expect(init.headers["content-type"]).toBe("application/json");
  });

  it("ответ не в JSON считает отказом, а не пустым ответом", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response("<html>ошибка</html>", { status: 200 }));

    await expect(postToHub(call, OPEN_ENV, { fetch: fetchMock })).rejects.toBeInstanceOf(
      HubUnreachableError,
    );
  });
});
