// Весь путь: записанный ответ хаба → каталог, статусы, тарифы и цена, которую
// можно показать водителю. Сети здесь нет ни одной — `fetch` подставной.

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { FeatureClosedError } from "@/lib/exchange/gates";
import { prisma } from "@/lib/prisma";

import { readTariffForConnector } from "../catalogue";
import { priceTariff } from "../tariff";
import { pullCatalogue, pullPricing, pullStatuses } from "./sync";

const HUB = "oicp-sync-test";

const OPEN_ENV = {
  HUB_ROAMING: "open",
  EMSP_PROVIDER_ID: "SK-PWT",
  HUB_OICP_URL: "https://service.hubject.com",
  HUB_OICP_TOKEN: "secret-token",
};

const EVSE_DATA = {
  content: {
    EvseData: {
      OperatorEvseData: [
        {
          OperatorID: "SK*ABC",
          OperatorName: "Nabíjačky s.r.o.",
          EvseDataRecord: [
            {
              EvseID: "SK*ABC*E100",
              ChargingPoolID: "SK*ABC*P1",
              ChargingStationNames: [{ lang: "en", value: "Aupark Mall" }],
              Address: {
                Country: "SVK",
                City: "Bratislava",
                Street: "Einsteinova",
                HouseNum: "18",
                PostalCode: "85101",
              },
              GeoCoordinates: { DecimalDegree: { Latitude: "48.1234", Longitude: "17.1056" } },
              Plugs: ["Type 2 Outlet"],
              ChargingFacilities: [
                { PowerType: "AC_3_PHASE", Power: 22, Voltage: 400, Amperage: 32 },
              ],
              AuthenticationModes: ["REMOTE"],
              IsOpen24Hours: true,
            },
            {
              // Эта точка в каталог не попадёт: страну назвать нечем.
              EvseID: "SK*ABC*E999",
              Address: { City: "Bratislava", Street: "Einsteinova" },
              GeoCoordinates: { DecimalDegree: { Latitude: "48.1", Longitude: "17.1" } },
              Plugs: ["Type 2 Outlet"],
            },
          ],
        },
      ],
    },
  },
};

const STATUSES = {
  EvseStatuses: {
    OperatorEvseStatus: [
      {
        OperatorID: "SK*ABC",
        EvseStatusRecord: [
          { EvseID: "SK*ABC*E100", EvseStatus: "Occupied" },
          { EvseID: "SK*ABC*E404", EvseStatus: "Available" },
        ],
      },
    ],
  },
};

const PRODUCTS = {
  content: {
    PricingProductData: [
      {
        OperatorID: "SK*ABC",
        OperatorName: "Nabíjačky s.r.o.",
        PricingDefaultPriceCurrency: "EUR",
        PricingProductDataRecords: [
          {
            ProductID: "AC",
            ReferenceUnit: "KILOWATT_HOUR",
            ProductPriceCurrency: "EUR",
            PricePerReferenceUnit: 0.39,
            IsValid24hours: true,
          },
          {
            // Минимальную плату движок выразить не умеет — продукт отклоняется.
            ProductID: "MIN",
            ReferenceUnit: "KILOWATT_HOUR",
            ProductPriceCurrency: "EUR",
            PricePerReferenceUnit: 0.3,
            AdditionalReferences: [
              { AdditionalReference: "MINIMUM FEE", PricePerAdditionalReferenceUnit: 2 },
            ],
          },
        ],
      },
    ],
  },
};

const EVSE_PRICING = {
  content: {
    EvsePricing: [
      { EvseID: "SK*ABC*E100", EvseIDProductList: ["AC"] },
      { EvseID: "SK*ABC*E404", EvseIDProductList: ["AC"] },
    ],
  },
};

function responder(bodies: unknown[]) {
  const queue = [...bodies];
  return vi.fn().mockImplementation(async () => {
    const body = queue.shift() ?? {};
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
}

async function cleanup() {
  await prisma.hubMessage.deleteMany({ where: { hubId: HUB } });
  await prisma.roamingTariff.deleteMany({ where: { hubId: HUB } });
  await prisma.roamingLocation.deleteMany({ where: { hubId: HUB } });
  await prisma.roamingEvse.deleteMany({ where: { hubId: HUB } });
  await prisma.roamingParty.deleteMany({ where: { hubId: HUB } });
}

beforeEach(cleanup);
afterAll(cleanup);

describe("pullCatalogue", () => {
  it("при закрытом гейте не ходит и каталог не трогает", async () => {
    const fetchMock = vi.fn();
    await expect(pullCatalogue({ hubId: HUB }, {}, { fetch: fetchMock })).rejects.toBeInstanceOf(
      FeatureClosedError,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("кладёт станцию в каталог, а непригодную точку называет", async () => {
    const out = await pullCatalogue({ hubId: HUB }, OPEN_ENV, {
      fetch: responder([EVSE_DATA]),
    });

    expect(out.parties).toHaveLength(1);
    expect(out.parties[0].locations).toBe(1);
    expect(out.records).toBe(2);
    expect(out.skipped).toHaveLength(1);
    expect(out.skipped[0].evseId).toBe("SK*ABC*E999");

    const location = await prisma.roamingLocation.findUnique({
      where: { hubId_locationId: { hubId: HUB, locationId: "pool:SK*ABC*P1" } },
      include: { evses: { include: { connectors: true } } },
    });
    expect(location?.city).toBe("Bratislava");
    expect(location?.timeZone).toBe("Europe/Bratislava");
    expect(location?.evses).toHaveLength(1);
    expect(location?.evses[0].connectors[0]).toMatchObject({
      connectorId: "1",
      standard: "IEC_62196_T2",
      format: "SOCKET",
      powerType: "AC_3_PHASE",
    });

    // Обмен виден в журнале: отправленное и полученное.
    const rows = await prisma.hubMessage.findMany({ where: { hubId: HUB } });
    expect(rows.map((row) => row.direction).sort()).toEqual(["IN", "OUT"]);
  });
});

describe("pullStatuses", () => {
  it("ставит статус знакомой точке и называет незнакомую", async () => {
    await pullCatalogue({ hubId: HUB }, OPEN_ENV, { fetch: responder([EVSE_DATA]) });

    const out = await pullStatuses({ hubId: HUB }, OPEN_ENV, { fetch: responder([STATUSES]) });

    expect(out.applied).toBe(1);
    expect(out.unknownEvses).toEqual(["SK*ABC*E404"]);

    const evse = await prisma.roamingEvse.findUnique({
      where: { hubId_evseId: { hubId: HUB, evseId: "SK*ABC*E100" } },
    });
    expect(evse?.status).toBe("OCCUPIED");
  });
});

describe("pullPricing", () => {
  it("кладёт годный тариф, отклоняет непригодный и привязывает его к разъёму", async () => {
    await pullCatalogue({ hubId: HUB }, OPEN_ENV, { fetch: responder([EVSE_DATA]) });

    const out = await pullPricing({ hubId: HUB }, OPEN_ENV, {
      fetch: responder([PRODUCTS, EVSE_PRICING]),
    });

    expect(out.tariffs).toBe(1);
    expect(out.rejected).toHaveLength(1);
    expect(out.rejected[0].tariffId).toBe("SK*ABC:MIN");
    expect(out.connectors).toBe(1);
    expect(out.unknownEvses).toEqual(["SK*ABC*E404"]);

    // И тогда цену можно посчитать — ровно то, что увидит водитель.
    const tariff = await readTariffForConnector(
      { hubId: HUB, evseId: "SK*ABC*E100", connectorId: "1" },
      OPEN_ENV,
    );
    const price = priceTariff(tariff, [
      { startedAt: new Date("2026-12-19T10:00:00Z"), energyKwh: 23.456, durationSec: 1800 },
    ]);
    // 23,456 × 0,39 = 9,14784 → 9,15
    expect(price.cpoTotal).toBe(9.15);
    expect(price.currency).toBe("EUR");
  });
});

describe("pullCatalogue — приём частями", () => {
  /** Выгрузка одного оператора на `count` точек. */
  function manyEvses(count: number, options: { operatorLast?: boolean } = {}) {
    const records = Array.from({ length: count }, (_, i) => ({
      EvseID: `SK*ABC*E${1000 + i}`,
      ChargingPoolID: `SK*ABC*P${i}`,
      Address: {
        Country: "SVK",
        City: "Bratislava",
        Street: "Einsteinova",
        HouseNum: String(i),
      },
      GeoCoordinates: { DecimalDegree: { Latitude: "48.1234", Longitude: "17.1056" } },
      Plugs: ["Type 2 Outlet"],
    }));

    const wrapper = options.operatorLast
      ? { EvseDataRecord: records, OperatorID: "SK*ABC", OperatorName: "Nabíjačky s.r.o." }
      : { OperatorID: "SK*ABC", OperatorName: "Nabíjačky s.r.o.", EvseDataRecord: records };

    return { EvseData: { OperatorEvseData: [wrapper] } };
  }

  it("принимает выгрузку, которая больше пачки", async () => {
    const out = await pullCatalogue({ hubId: HUB, batchSize: 7 }, OPEN_ENV, {
      fetch: responder([manyEvses(20)]),
    });

    expect(out.records).toBe(20);
    expect(out.parties[0].locations).toBe(20);
    expect(await prisma.roamingLocation.count({ where: { hubId: HUB } })).toBe(20);
  });

  it("станция, точки которой пришли разными пачками, не теряет первую", async () => {
    // Точки одного двора лежат в выгрузке не подряд: приём пачки обязан идти
    // без поэлементной уборки, иначе вторая пачка снимет точки первой.
    const paired = {
      EvseData: {
        OperatorEvseData: [
          {
            OperatorID: "SK*ABC",
            EvseDataRecord: [0, 1].map((i) => ({
              EvseID: `SK*ABC*E${2000 + i}`,
              ChargingPoolID: "SK*ABC*PAIR",
              Address: { Country: "SVK", City: "Bratislava", Street: "Einsteinova", HouseNum: "1" },
              GeoCoordinates: { DecimalDegree: { Latitude: "48.1", Longitude: "17.1" } },
              Plugs: ["Type 2 Outlet"],
            })),
          },
        ],
      },
    };

    const out = await pullCatalogue({ hubId: HUB, batchSize: 1 }, OPEN_ENV, {
      fetch: responder([paired]),
    });

    expect(out.records).toBe(2);
    const evses = await prisma.roamingEvse.findMany({ where: { hubId: HUB } });
    expect(evses).toHaveLength(2);
    expect(evses.filter((row) => row.removedAt === null)).toHaveLength(2);
  });

  it("станции, которой в выгрузке больше нет, ставит отметку снятия", async () => {
    await pullCatalogue({ hubId: HUB, batchSize: 3 }, OPEN_ENV, {
      fetch: responder([manyEvses(5)]),
    });

    const out = await pullCatalogue({ hubId: HUB, batchSize: 3 }, OPEN_ENV, {
      fetch: responder([manyEvses(3)]),
    });

    expect(out.swept.locations).toBe(2);
    const gone = await prisma.roamingLocation.findMany({
      where: { hubId: HUB, removedAt: { not: null } },
    });
    expect(gone.map((row) => row.locationId).sort()).toEqual(["pool:SK*ABC*P3", "pool:SK*ABC*P4"]);
  });

  it("оборванный поток ничего не снимает: принятое остаётся, уборки нет", async () => {
    await pullCatalogue({ hubId: HUB, batchSize: 3 }, OPEN_ENV, {
      fetch: responder([manyEvses(5)]),
    });

    const torn = JSON.stringify(manyEvses(5)).slice(0, 400);
    await expect(
      pullCatalogue({ hubId: HUB, batchSize: 1, retries: 0 }, OPEN_ENV, {
        fetch: vi.fn().mockResolvedValue(new Response(torn, { status: 200 })),
      }),
    ).rejects.toThrow();

    const alive = await prisma.roamingLocation.count({
      where: { hubId: HUB, removedAt: null },
    });
    expect(alive).toBe(5);
  });

  it("пустая выгрузка каталог не сокращает", async () => {
    await pullCatalogue({ hubId: HUB, batchSize: 3 }, OPEN_ENV, {
      fetch: responder([manyEvses(5)]),
    });

    const out = await pullCatalogue({ hubId: HUB }, OPEN_ENV, {
      fetch: responder([{ EvseData: { OperatorEvseData: [{ OperatorID: "SK*ABC", EvseDataRecord: [] }] } }]),
    });

    expect(out.records).toBe(0);
    expect(out.swept).toEqual({ locations: 0, evses: 0, connectors: 0 });
    expect(await prisma.roamingLocation.count({ where: { hubId: HUB, removedAt: null } })).toBe(5);
  });

  it("ответ без нужного ключа — отказ разбора, а не «станций нет»", async () => {
    await expect(
      pullCatalogue({ hubId: HUB, retries: 0 }, OPEN_ENV, {
        fetch: responder([{ content: { Result: true } }]),
      }),
    ).rejects.toThrow(/EvseDataRecord/);
  });

  it("имя стороны после массива записей выгрузку не ломает", async () => {
    const out = await pullCatalogue({ hubId: HUB, batchSize: 3 }, OPEN_ENV, {
      fetch: responder([manyEvses(10, { operatorLast: true })]),
    });

    expect(out.records).toBe(10);
    expect(out.skippedTotal).toBe(0);
    expect(out.parties[0].party.partyId).toBe("ABC");
    expect(await prisma.roamingLocation.count({ where: { hubId: HUB } })).toBe(10);
  });

  it("придерживать записи без стороны бесконечно не станет", async () => {
    await expect(
      pullCatalogue(
        { hubId: HUB, batchSize: 3, unnamedLimit: 5, retries: 0 },
        OPEN_ENV,
        { fetch: responder([manyEvses(20, { operatorLast: true })]) },
      ),
    ).rejects.toThrow(/OperatorID/);
  });

  it("в ответе о выгрузке есть и байты потока", async () => {
    const body = manyEvses(4);
    const out = await pullCatalogue({ hubId: HUB }, OPEN_ENV, { fetch: responder([body]) });
    expect(out.bodyBytes).toBe(Buffer.byteLength(JSON.stringify(body), "utf8"));
  });
});
