// Разбор тела хаба потоком: сторож равенства с `JSON.parse` и сторож памяти.
//
// Равенство проверяется на тех же телах, что ходят в адаптере: разбор, который
// «почти как JSON.parse», тихо испортил бы координаты станции или цену.

import { describe, expect, it } from "vitest";

import { JsonStreamError, streamJson, type StreamedRecord } from "./json-stream";

function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/** Подача одним куском. */
function whole(text: string): Uint8Array[] {
  return [bytes(text)];
}

/** Подача по одному байту: проверяет границы знаков, чисел и строк. */
function byByte(text: string): Uint8Array[] {
  return [...bytes(text)].map((b) => Uint8Array.of(b));
}

async function parse(text: string, chunks = whole) {
  const records: StreamedRecord[] = [];
  const out = await streamJson(chunks(text), {
    paths: [["EvseData", "OperatorEvseData", "*", "EvseDataRecord"]],
    onRecord: (record) => {
      records.push({ value: record.value, parent: { ...(record.parent ?? {}) } });
    },
  });
  return { ...out, records };
}

const BODIES = [
  "null",
  "true",
  "false",
  "0",
  "-0.5",
  "1e3",
  "-2.5E-4",
  '"простая строка"',
  '"знаки: \\" \\\\ \\/ \\b \\f \\n \\r \\t"',
  '"юникод: \\u0421\\u041b \\ud83d\\ude00"',
  '"многобайтные прямо в теле: Žilina, Košice, 😀"',
  "[]",
  "{}",
  "[1,2,[3,[4]],{}]",
  '{"a":{"b":[{"c":null}]},"d":[true,false]}',
  '  {\n  "a" : 1 ,\n  "b" : [ 2 , 3 ]\n }  ',
] as const;

describe("streamJson — равенство с JSON.parse", () => {
  for (const body of BODIES) {
    it(`разбирает как JSON.parse: ${body.slice(0, 40)}`, async () => {
      const one = await parse(body);
      const split = await parse(body, byByte);

      expect(one.envelope).toEqual(JSON.parse(body));
      expect(split.envelope).toEqual(JSON.parse(body));
      expect(one.records).toEqual([]);
    });
  }

  it("числа остаются числами, а не строками", async () => {
    const { envelope } = await parse('{"lat":48.148598,"lon":17.107748,"kw":150}');
    expect(envelope).toEqual({ lat: 48.148598, lon: 17.107748, kw: 150 });
  });
});

describe("streamJson — отказы", () => {
  const BROKEN = [
    ['{"a":1,}', "лишняя запятая в объекте"],
    ["[1,2,]", "лишняя запятая в массиве"],
    ['{"a":1', "обрыв в середине объекта"],
    ['"незакрытая строка', "обрыв в середине строки"],
    ["{1:2}", "ключ не строка"],
    ["", "пустое тело"],
    ['{"a":1} лишнее', "мусор после корня"],
    ["[1 2]", "пропущена запятая"],
    ["{'a':1}", "одинарные кавычки"],
    ["nul", "обрезанный литерал"],
    ['{"a":undefined}', "значение не по JSON"],
    ["01", "ведущий ноль"],
  ] as const;

  for (const [body, why] of BROKEN) {
    it(`отказывается разбирать: ${why}`, async () => {
      await expect(parse(body)).rejects.toBeInstanceOf(JsonStreamError);
      await expect(parse(body, byByte)).rejects.toBeInstanceOf(JsonStreamError);
    });
  }
});

const CATALOGUE = JSON.stringify({
  EvseData: {
    OperatorEvseData: [
      {
        OperatorID: "SK*ABC",
        OperatorName: "Prvý operátor",
        EvseDataRecord: [{ EvseID: "SK*ABC*E1" }, { EvseID: "SK*ABC*E2" }],
      },
      {
        OperatorID: "CZ*XYZ",
        EvseDataRecord: [{ EvseID: "CZ*XYZ*E1" }],
      },
    ],
  },
});

describe("streamJson — отмеченные записи", () => {
  it("выдаёт записи наружу и не кладёт их в конверт", async () => {
    const { envelope, records } = await parse(CATALOGUE);

    expect(records.map((r) => (r.value as { EvseID: string }).EvseID)).toEqual([
      "SK*ABC*E1",
      "SK*ABC*E2",
      "CZ*XYZ*E1",
    ]);
    // Тело в памяти не остаётся: ради этого всё и затевалось.
    expect(envelope).toEqual({
      EvseData: {
        OperatorEvseData: [
          { OperatorID: "SK*ABC", OperatorName: "Prvý operátor", EvseDataRecord: [] },
          { OperatorID: "CZ*XYZ", EvseDataRecord: [] },
        ],
      },
    });
  });

  it("при подаче по байту выдаёт те же записи", async () => {
    const { records } = await parse(CATALOGUE, byByte);
    expect(records.map((r) => (r.value as { EvseID: string }).EvseID)).toEqual([
      "SK*ABC*E1",
      "SK*ABC*E2",
      "CZ*XYZ*E1",
    ]);
  });

  it("отдаёт обёртку оператора: в OICP сторона лежит в ней, а не в записи", async () => {
    const { records } = await parse(CATALOGUE);
    expect(records[0].parent).toMatchObject({ OperatorID: "SK*ABC" });
    expect(records[2].parent).toMatchObject({ OperatorID: "CZ*XYZ" });
  });

  it("обёртка — живая ссылка: поле после массива появляется позже выдачи", async () => {
    const body = JSON.stringify({
      EvseData: {
        OperatorEvseData: [{ EvseDataRecord: [{ EvseID: "SK*ABC*E1" }], OperatorID: "SK*ABC" }],
      },
    });

    const seen: { atRecord: unknown; parent: Record<string, unknown> | null }[] = [];
    await streamJson(whole(body), {
      paths: [["EvseData", "OperatorEvseData", "*", "EvseDataRecord"]],
      onRecord: (record) => {
        seen.push({ atRecord: record.parent?.OperatorID, parent: record.parent });
      },
    });

    // В миг выдачи оператора ещё нет — он в теле стоит после массива…
    expect(seen[0].atRecord).toBeUndefined();
    // …но ссылка живая, и к концу разбора он в ней есть.
    expect(seen[0].parent).toMatchObject({ OperatorID: "SK*ABC" });
  });

  it("принимает несколько отмеченных путей: плоская форма конверта тоже", async () => {
    const flat = JSON.stringify({ EvseData: { EvseDataRecord: [{ EvseID: "SK*ABC*E9" }] } });
    const ids: string[] = [];
    await streamJson(whole(flat), {
      paths: [
        ["EvseData", "OperatorEvseData", "*", "EvseDataRecord"],
        ["EvseData", "EvseDataRecord"],
      ],
      onRecord: (record) => {
        ids.push((record.value as { EvseID: string }).EvseID);
      },
    });
    expect(ids).toEqual(["SK*ABC*E9"]);
  });

  it("путь сверяется хвостом: обёртка `content` конверта не мешает", async () => {
    const wrapped = JSON.stringify({
      content: { EvseData: { OperatorEvseData: [{ EvseDataRecord: [{ EvseID: "SK*ABC*E7" }] }] } },
    });
    const { records } = await parse(wrapped);
    expect(records.map((r) => (r.value as { EvseID: string }).EvseID)).toEqual(["SK*ABC*E7"]);
  });

  it("массив с тем же именем в другом месте записями не считает", async () => {
    const body = JSON.stringify({ EvseDataRecord: [{ EvseID: "подделка" }] });
    const { envelope, records } = await parse(body);
    expect(records).toEqual([]);
    expect(envelope).toEqual({ EvseDataRecord: [{ EvseID: "подделка" }] });
  });

  it("ждёт обработчика записи: приём в базу идёт медленнее разбора", async () => {
    const order: string[] = [];
    await streamJson(whole(CATALOGUE), {
      paths: [["EvseData", "OperatorEvseData", "*", "EvseDataRecord"]],
      onRecord: async (record) => {
        order.push(`начал ${(record.value as { EvseID: string }).EvseID}`);
        await new Promise((resolve) => setTimeout(resolve, 1));
        order.push(`кончил ${(record.value as { EvseID: string }).EvseID}`);
      },
    });

    expect(order).toEqual([
      "начал SK*ABC*E1",
      "кончил SK*ABC*E1",
      "начал SK*ABC*E2",
      "кончил SK*ABC*E2",
      "начал CZ*XYZ*E1",
      "кончил CZ*XYZ*E1",
    ]);
  });

  it("считает выданные записи", async () => {
    const { records: count } = await streamJson(whole(CATALOGUE), {
      paths: [["EvseData", "OperatorEvseData", "*", "EvseDataRecord"]],
      onRecord: () => {},
    });
    expect(count).toBe(3);
  });

  it("не держит в памяти ни одной из десяти тысяч записей", async () => {
    const big = JSON.stringify({
      EvseData: {
        OperatorEvseData: [
          {
            OperatorID: "SK*ABC",
            EvseDataRecord: Array.from({ length: 10_000 }, (_, i) => ({
              EvseID: `SK*ABC*E${i}`,
              Address: { City: "Bratislava", Street: "Mlynské nivy 16" },
            })),
          },
        ],
      },
    });

    let seen = 0;
    const { envelope } = await streamJson(whole(big), {
      paths: [["EvseData", "OperatorEvseData", "*", "EvseDataRecord"]],
      onRecord: () => {
        seen += 1;
      },
    });

    expect(seen).toBe(10_000);
    const operators = (envelope as { EvseData: { OperatorEvseData: { EvseDataRecord: [] }[] } })
      .EvseData.OperatorEvseData;
    expect(operators[0].EvseDataRecord).toEqual([]);
  });

  it("отказ обработчика прекращает разбор", async () => {
    await expect(
      streamJson(whole(CATALOGUE), {
        paths: [["EvseData", "OperatorEvseData", "*", "EvseDataRecord"]],
        onRecord: () => {
          throw new Error("приём в базу упал");
        },
      }),
    ).rejects.toThrow("приём в базу упал");
  });
});

describe("streamJson — память", () => {
  /**
   * Тело одним куском: имя оператора и запись на 8 МиБ приходят вместе. Это
   * важно — срез держит именно тот кусок, из которого вырезан, и разложи мы
   * имя и запись по разным кускам, сторож ничего бы не поймал.
   */
  function* hugeBody(): Generator<string> {
    yield (
      '{"EvseData":{"OperatorEvseData":[{"OperatorName":"Nabíjačky s.r.o. Bratislava",' +
      '"EvseDataRecord":[' +
      `{"EvseID":"SK*ABC*E1","Padding":"${"x".repeat(8_000_000)}"}` +
      "]}]}}"
    );
  }

  it("строка конверта не держит кусок тела, из которого вырезана", async () => {
    // Сторож находки 21.12: `slice` в V8 даёт SlicedString со ссылкой на
    // родителя, и `OperatorName` в конверте удерживал весь кусок тела — на
    // миллионе точек это было 1,25 ГиБ живого набора при конверте в 14 тысяч
    // знаков. Конверт обязан держать **свои** строки.
    const gc = (globalThis as { gc?: () => void }).gc;
    expect(gc, "прогон без --expose-gc: сторож памяти не работает").toBeTypeOf("function");

    gc!();
    const before = process.memoryUsage().heapUsed;

    let seen = 0;
    const { envelope } = await streamJson(hugeBody(), {
      paths: [["EvseData", "OperatorEvseData", "*", "EvseDataRecord"]],
      onRecord: () => {
        seen += 1;
      },
    });

    gc!();
    const after = process.memoryUsage().heapUsed;

    expect(seen).toBe(1);
    expect(
      (envelope as { EvseData: { OperatorEvseData: { OperatorName: string }[] } }).EvseData
        .OperatorEvseData[0].OperatorName,
    ).toBe("Nabíjačky s.r.o. Bratislava");
    // Запись весила 8 МиБ, в памяти — 16 МиБ. Срез удержал бы её целиком.
    expect((after - before) / 1048576).toBeLessThan(2);
  });
});
