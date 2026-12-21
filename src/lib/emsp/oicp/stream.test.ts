// Потоковая выгрузка: гейт, журнал, правила повтора.
//
// Журнал здесь подставной (`deps.record`): дело этого файла — что именно
// транспорт о потоке записывает, а не как строка ложится в базу.

import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import { FeatureClosedError } from "@/lib/exchange/gates";

import { HubUnreachableError } from "./client";
import { streamFromHub, type HubStreamCall } from "./stream";
import type { StreamedRecord } from "./json-stream";

const OPEN_ENV = {
  HUB_ROAMING: "open",
  EMSP_PROVIDER_ID: "SK-PWT",
  HUB_OICP_URL: "https://service.hubject.com",
  HUB_OICP_TOKEN: "secret-token",
};

const BODY = JSON.stringify({
  EvseData: {
    OperatorEvseData: [
      {
        OperatorID: "SK*ABC",
        EvseDataRecord: [{ EvseID: "SK*ABC*E1" }, { EvseID: "SK*ABC*E2" }],
      },
    ],
  },
});

/** Ответ, тело которого приходит кусками — как у настоящего хаба. */
function streamed(text: string, options: { status?: number; tearAfter?: number } = {}): Response {
  const pieces: string[] = [];
  for (let i = 0; i < text.length; i += 32) pieces.push(text.slice(i, i + 32));

  let sent = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (options.tearAfter !== undefined && sent >= options.tearAfter) {
        controller.error(new Error("соединение оборвано"));
        return;
      }
      const piece = pieces[sent];
      sent += 1;
      if (piece === undefined) {
        controller.close();
        return;
      }
      controller.enqueue(new TextEncoder().encode(piece));
    },
  });

  return new Response(body, {
    status: options.status ?? 200,
    headers: { "content-type": "application/json" },
  });
}

function callOf(extra: Partial<HubStreamCall> = {}): HubStreamCall {
  const records: StreamedRecord[] = [];
  return {
    hubId: "oicp-stream-test",
    module: "Locations",
    action: "pullEvseData",
    endpoint: "pullEvseData",
    body: { ProviderID: "SK-PWT" },
    paths: [["EvseData", "OperatorEvseData", "*", "EvseDataRecord"]],
    onRecord: (record) => {
      records.push(record);
    },
    ...extra,
  };
}

describe("streamFromHub — чего он не делает", () => {
  it("при закрытом гейте никуда не ходит", async () => {
    const fetchMock = vi.fn();
    const record = vi.fn();

    await expect(streamFromHub(callOf(), {}, { fetch: fetchMock, record })).rejects.toBeInstanceOf(
      FeatureClosedError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it("потоком ходят только выгрузки станций: команду не пускает", async () => {
    const fetchMock = vi.fn();
    const record = vi.fn();

    await expect(
      streamFromHub(
        callOf({ module: "Commands" as HubStreamCall["module"] }),
        OPEN_ENV,
        { fetch: fetchMock, record },
      ),
    ).rejects.toThrow(/Locations/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("streamFromHub — записи и журнал", () => {
  it("выдаёт записи и считает их", async () => {
    const seen: string[] = [];
    const fetchMock = vi.fn().mockResolvedValue(streamed(BODY));

    const out = await streamFromHub(
      callOf({
        onRecord: (record) => {
          seen.push((record.value as { EvseID: string }).EvseID);
        },
      }),
      OPEN_ENV,
      { fetch: fetchMock, record: vi.fn() },
    );

    expect(seen).toEqual(["SK*ABC*E1", "SK*ABC*E2"]);
    expect(out.records).toBe(2);
    expect(out.httpStatus).toBe(200);
  });

  it("пишет строку отправленного до запроса", async () => {
    const order: string[] = [];
    const record = vi.fn(async (input: { direction: string }) => {
      order.push(`журнал ${input.direction}`);
      return undefined as never;
    });
    const fetchMock = vi.fn(async () => {
      order.push("запрос");
      return streamed(BODY);
    });

    await streamFromHub(callOf(), OPEN_ENV, { fetch: fetchMock, record });

    expect(order).toEqual(["журнал OUT", "запрос", "журнал IN"]);
  });

  it("в строку полученного кладёт байты и хеш потока, а не тело", async () => {
    const record = vi.fn();
    const fetchMock = vi.fn().mockResolvedValue(streamed(BODY));

    const out = await streamFromHub(callOf(), OPEN_ENV, { fetch: fetchMock, record });

    const expected = createHash("sha256").update(Buffer.from(BODY, "utf8")).digest("hex");
    expect(out.bodyHash).toBe(expected);
    expect(out.bodyBytes).toBe(Buffer.byteLength(BODY, "utf8"));

    const incoming = record.mock.calls.map((c) => c[0]).find((c) => c.direction === "IN");
    expect(incoming).toMatchObject({ ok: true, httpStatus: 200, rawHash: expected });
    expect(incoming.rawBytes).toBe(Buffer.byteLength(BODY, "utf8"));
    // Конверт без записей, образец записей и счёт — но не весь каталог.
    expect(incoming.body).toMatchObject({ records: 2 });
    expect(JSON.stringify(incoming.body)).toContain("SK*ABC*E1");
    expect(
      (incoming.body as { envelope: { EvseData: { OperatorEvseData: { EvseDataRecord: [] }[] } } })
        .envelope.EvseData.OperatorEvseData[0].EvseDataRecord,
    ).toEqual([]);
  });

  it("образец в журнале ограничен: весь каталог туда не ложится", async () => {
    const body = JSON.stringify({
      EvseData: {
        OperatorEvseData: [
          {
            OperatorID: "SK*ABC",
            EvseDataRecord: Array.from({ length: 50 }, (_, i) => ({ EvseID: `SK*ABC*E${i}` })),
          },
        ],
      },
    });
    const record = vi.fn();

    await streamFromHub(callOf({ sampleSize: 3 }), OPEN_ENV, {
      fetch: vi.fn().mockResolvedValue(streamed(body)),
      record,
    });

    const incoming = record.mock.calls.map((c) => c[0]).find((c) => c.direction === "IN");
    expect((incoming.body as { sample: unknown[] }).sample).toHaveLength(3);
    expect((incoming.body as { records: number }).records).toBe(50);
  });
});

describe("streamFromHub — повторы", () => {
  it("повторяет, пока тело не началось", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("шлюз не отвечает", { status: 502 }))
      .mockResolvedValueOnce(streamed(BODY));

    const out = await streamFromHub(callOf({ retries: 2 }), OPEN_ENV, {
      fetch: fetchMock,
      record: vi.fn(),
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(out.records).toBe(2);
  });

  it("после первой записи не повторяет: часть выгрузки уже принята", async () => {
    const fetchMock = vi.fn(async () => streamed(BODY, { tearAfter: 3 }));
    const seen: string[] = [];

    await expect(
      streamFromHub(
        callOf({
          retries: 2,
          onRecord: (record) => {
            seen.push((record.value as { EvseID: string }).EvseID);
          },
        }),
        OPEN_ENV,
        { fetch: fetchMock, record: vi.fn() },
      ),
    ).rejects.toBeInstanceOf(HubUnreachableError);

    expect(seen).toEqual(["SK*ABC*E1"]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("обрыв пишет в журнал принятое: по байтам видно, где встало", async () => {
    const record = vi.fn();

    await expect(
      streamFromHub(callOf(), OPEN_ENV, {
        fetch: vi.fn(async () => streamed(BODY, { tearAfter: 3 })),
        record,
      }),
    ).rejects.toBeInstanceOf(HubUnreachableError);

    const incoming = record.mock.calls.map((c) => c[0]).find((c) => c.direction === "IN");
    expect(incoming).toMatchObject({ ok: false });
    expect(incoming.error).toMatch(/оборв/i);
    expect(incoming.rawBytes).toBe(96);
  });

  it("тело не по JSON — отказ, и это отказ, а не пустая выгрузка", async () => {
    const record = vi.fn();

    await expect(
      streamFromHub(callOf(), OPEN_ENV, {
        fetch: vi.fn().mockResolvedValue(streamed("<html>мы на профилактике</html>")),
        record,
      }),
    ).rejects.toBeInstanceOf(HubUnreachableError);

    const incoming = record.mock.calls.map((c) => c[0]).find((c) => c.direction === "IN");
    expect(incoming).toMatchObject({ ok: false });
  });

  it("ответ без тела вовсе — отказ", async () => {
    await expect(
      streamFromHub(callOf(), OPEN_ENV, {
        fetch: vi.fn().mockResolvedValue(new Response(null, { status: 204 })),
        record: vi.fn(),
      }),
    ).rejects.toBeInstanceOf(HubUnreachableError);
  });
});
