import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { FeatureClosedError } from "@/lib/exchange/gates";
import { prisma } from "@/lib/prisma";

import {
  type CatalogueLocation,
  applyCatalogueBatch,
  TariffAmbiguousError,
  TariffNotUnderstoodError,
  UnknownEvseError,
  applyEvseStatus,
  parseCpoTariff,
  readTariffForConnector,
  readTariffForEvse,
  sweepCatalogue,
  syncLocations,
  upsertLocation,
  upsertParty,
  upsertTariff,
} from "./catalogue";
import { TariffUnknownError } from "./tariff";

const HUB = "catalogue-test";

const OPEN_ENV = {
  HUB_ROAMING: "open",
  EMSP_PROVIDER_ID: "SK-PWT",
  HUB_OICP_URL: "https://service.hubject.com",
  HUB_OICP_TOKEN: "secret-token",
};

const PARTY = {
  hubId: HUB,
  countryCode: "SK",
  partyId: "ABC",
  role: "CPO",
  name: "Testovacia sieť",
};

function location(over: Partial<CatalogueLocation> = {}): CatalogueLocation {
  return {
    locationId: "LOC-1",
    name: "Bratislava Centrum",
    address: "Hlavná 1",
    city: "Bratislava",
    postalCode: "81101",
    countryCode: "SK",
    latitude: 48.148598,
    longitude: 17.107748,
    timeZone: "Europe/Bratislava",
    evses: [
      {
        evseId: "SK*ABC*E1001",
        status: "AVAILABLE",
        maxPowerKw: 150,
        connectors: [
          {
            connectorId: "1",
            standard: "IEC_62196_T2_COMBO",
            format: "CABLE",
            powerType: "DC",
            maxPowerKw: 150,
            tariffIds: ["TAR-DC"],
          },
        ],
      },
    ],
    ...over,
  };
}

const TARIFF_INPUT = {
  hubId: HUB,
  tariffId: "TAR-DC",
  currency: "EUR",
  timeZone: "Europe/Bratislava",
  elements: [
    {
      priceComponents: [
        { type: "ENERGY", price: 0.59, vat: 20, stepSize: 1 },
        { type: "TIME", price: 6, stepSize: 60 },
      ],
    },
  ],
};

async function cleanup() {
  await prisma.roamingCdr.deleteMany({ where: { hubId: HUB } });
  await prisma.roamingSession.deleteMany({ where: { hubId: HUB } });
  await prisma.roamingConnector.deleteMany({ where: { evse: { hubId: HUB } } });
  await prisma.roamingEvse.deleteMany({ where: { hubId: HUB } });
  await prisma.roamingLocation.deleteMany({ where: { hubId: HUB } });
  await prisma.roamingTariff.deleteMany({ where: { hubId: HUB } });
  await prisma.roamingParty.deleteMany({ where: { hubId: HUB } });
}

beforeEach(cleanup);
afterAll(cleanup);

describe("parseCpoTariff", () => {
  it("принимает тариф формы OCPI и отдаёт его в форме движка", () => {
    const tariff = parseCpoTariff(TARIFF_INPUT);
    expect(tariff.currency).toBe("EUR");
    expect(tariff.elements[0].priceComponents[0]).toEqual({
      type: "ENERGY",
      price: 0.59,
      vat: 20,
      stepSize: 1,
    });
  });

  it("ставку НДС не выдумывает: нет поля — null", () => {
    const tariff = parseCpoTariff(TARIFF_INPUT);
    expect(tariff.elements[0].priceComponents[1].vat).toBeNull();
  });

  it("отказывает на валюте не по ISO 4217", () => {
    expect(() => parseCpoTariff({ ...TARIFF_INPUT, currency: "euro" })).toThrow(
      TariffNotUnderstoodError,
    );
  });

  it("отказывает на часовом поясе, которого нет", () => {
    expect(() =>
      parseCpoTariff({ ...TARIFF_INPUT, timeZone: "Europe/Atlantis" }),
    ).toThrow(TariffNotUnderstoodError);
  });

  it("отказывает на пустом перечне элементов", () => {
    expect(() => parseCpoTariff({ ...TARIFF_INPUT, elements: [] })).toThrow(
      TariffNotUnderstoodError,
    );
  });

  it("отказывает на неизвестной размерности", () => {
    expect(() =>
      parseCpoTariff({
        ...TARIFF_INPUT,
        elements: [{ priceComponents: [{ type: "GOODWILL", price: 1 }] }],
      }),
    ).toThrow(TariffNotUnderstoodError);
  });

  it("отказывает на цене, которая не число", () => {
    expect(() =>
      parseCpoTariff({
        ...TARIFF_INPUT,
        elements: [{ priceComponents: [{ type: "ENERGY", price: "0.59" }] }],
      }),
    ).toThrow(TariffNotUnderstoodError);
  });

  it("переносит ограничения элемента как есть", () => {
    const tariff = parseCpoTariff({
      ...TARIFF_INPUT,
      elements: [
        {
          priceComponents: [{ type: "ENERGY", price: 0.3 }],
          restrictions: { startTime: "22:00", endTime: "06:00", maxPowerKw: 22 },
        },
      ],
    });
    expect(tariff.elements[0].restrictions).toEqual({
      startTime: "22:00",
      endTime: "06:00",
      maxPowerKw: 22,
    });
  });
});

describe("каталог за гейтом", () => {
  it("при закрытом гейте не заводит ни стороны, ни станции", async () => {
    await expect(upsertParty(PARTY, {})).rejects.toBeInstanceOf(FeatureClosedError);
    await expect(
      upsertLocation({ hubId: HUB, party: PARTY, location: location() }, {}),
    ).rejects.toBeInstanceOf(FeatureClosedError);
    await expect(upsertTariff(TARIFF_INPUT, PARTY, {})).rejects.toBeInstanceOf(
      FeatureClosedError,
    );

    expect(await prisma.roamingParty.count({ where: { hubId: HUB } })).toBe(0);
    expect(await prisma.roamingLocation.count({ where: { hubId: HUB } })).toBe(0);
  });
});

describe("приём станций", () => {
  it("заводит станцию с точкой и разъёмом, а второй раз не удваивает", async () => {
    await upsertLocation({ hubId: HUB, party: PARTY, location: location() }, OPEN_ENV);
    await upsertLocation({ hubId: HUB, party: PARTY, location: location() }, OPEN_ENV);

    expect(await prisma.roamingLocation.count({ where: { hubId: HUB } })).toBe(1);
    expect(await prisma.roamingEvse.count({ where: { hubId: HUB } })).toBe(1);
    expect(await prisma.roamingConnector.count({ where: { evse: { hubId: HUB } } })).toBe(1);
  });

  it("дельта обновляет поля станции и двигает lastSeenAt", async () => {
    const first = await upsertLocation(
      { hubId: HUB, party: PARTY, location: location() },
      OPEN_ENV,
    );
    const changed = await upsertLocation(
      { hubId: HUB, party: PARTY, location: location({ city: "Košice" }) },
      OPEN_ENV,
    );

    expect(changed.id).toBe(first.id);
    expect(changed.city).toBe("Košice");
    expect(changed.lastSeenAt.getTime()).toBeGreaterThanOrEqual(first.lastSeenAt.getTime());
  });

  it("разъём, которого в выгрузке больше нет, помечается, а не удаляется", async () => {
    await upsertLocation({ hubId: HUB, party: PARTY, location: location() }, OPEN_ENV);
    await upsertLocation(
      {
        hubId: HUB,
        party: PARTY,
        location: location({
          evses: [
            {
              evseId: "SK*ABC*E1001",
              status: "AVAILABLE",
              connectors: [
                {
                  connectorId: "2",
                  standard: "IEC_62196_T2",
                  format: "SOCKET",
                  powerType: "AC_3_PHASE",
                },
              ],
            },
          ],
        }),
      },
      OPEN_ENV,
    );

    const gone = await prisma.roamingConnector.findFirst({
      where: { evse: { hubId: HUB }, connectorId: "1" },
    });
    expect(gone?.removedAt).toBeInstanceOf(Date);
  });

  it("полная синхронизация помечает пропавшую станцию и возвращает вернувшуюся", async () => {
    await syncLocations(
      { hubId: HUB, party: PARTY, locations: [location(), location({ locationId: "LOC-2" })] },
      OPEN_ENV,
    );

    const first = await syncLocations(
      { hubId: HUB, party: PARTY, locations: [location()] },
      OPEN_ENV,
    );
    expect(first).toMatchObject({ upserted: 1, removed: 1, restored: 0 });

    const removed = await prisma.roamingLocation.findFirst({
      where: { hubId: HUB, locationId: "LOC-2" },
    });
    expect(removed?.removedAt).toBeInstanceOf(Date);

    const back = await syncLocations(
      { hubId: HUB, party: PARTY, locations: [location(), location({ locationId: "LOC-2" })] },
      OPEN_ENV,
    );
    expect(back).toMatchObject({ upserted: 2, removed: 0, restored: 1 });

    const restored = await prisma.roamingLocation.findFirst({
      where: { hubId: HUB, locationId: "LOC-2" },
    });
    expect(restored?.removedAt).toBeNull();
  });

  it("пустую полную выгрузку за синхронизацию не принимает", async () => {
    // Пустой ответ хаба — почти всегда его сбой, а не «у CPO не осталось
    // станций». Снести по нему весь каталог нельзя.
    await syncLocations({ hubId: HUB, party: PARTY, locations: [location()] }, OPEN_ENV);
    await expect(
      syncLocations({ hubId: HUB, party: PARTY, locations: [] }, OPEN_ENV),
    ).rejects.toThrow(/пуст/i);

    const alive = await prisma.roamingLocation.findFirst({ where: { hubId: HUB } });
    expect(alive?.removedAt).toBeNull();
  });
});

describe("статус точки", () => {
  it("двигает статус и время статуса", async () => {
    await upsertLocation({ hubId: HUB, party: PARTY, location: location() }, OPEN_ENV);
    const at = new Date("2026-12-19T10:00:00.000Z");

    const evse = await applyEvseStatus(
      { hubId: HUB, evseId: "SK*ABC*E1001", status: "OCCUPIED", at },
      OPEN_ENV,
    );

    expect(evse.status).toBe("OCCUPIED");
    expect(evse.statusAt?.toISOString()).toBe(at.toISOString());
  });

  it("статус неизвестной точки не заводит точку", async () => {
    await expect(
      applyEvseStatus(
        { hubId: HUB, evseId: "SK*ABC*E9999", status: "OCCUPIED", at: new Date() },
        OPEN_ENV,
      ),
    ).rejects.toThrow(/неизвестн/i);
    expect(await prisma.roamingEvse.count({ where: { hubId: HUB } })).toBe(0);
  });

  it("не принимает статус не из перечня", async () => {
    await upsertLocation({ hubId: HUB, party: PARTY, location: location() }, OPEN_ENV);
    await expect(
      applyEvseStatus(
        { hubId: HUB, evseId: "SK*ABC*E1001", status: "BROKEN", at: new Date() },
        OPEN_ENV,
      ),
    ).rejects.toThrow(/статус/i);
  });
});

describe("тариф разъёма", () => {
  it("отдаёт разобранный тариф движка", async () => {
    await upsertLocation({ hubId: HUB, party: PARTY, location: location() }, OPEN_ENV);
    await upsertTariff(TARIFF_INPUT, PARTY, OPEN_ENV);

    const tariff = await readTariffForConnector(
      { hubId: HUB, evseId: "SK*ABC*E1001", connectorId: "1" },
      OPEN_ENV,
    );

    expect(tariff.id).toBe("TAR-DC");
    expect(tariff.currency).toBe("EUR");
    expect(tariff.timeZone).toBe("Europe/Bratislava");
    expect(tariff.elements).toHaveLength(1);
  });

  it("без тарифа — TariffUnknownError, а не ноль", async () => {
    await upsertLocation({ hubId: HUB, party: PARTY, location: location() }, OPEN_ENV);
    await expect(
      readTariffForConnector(
        { hubId: HUB, evseId: "SK*ABC*E1001", connectorId: "1" },
        OPEN_ENV,
      ),
    ).rejects.toBeInstanceOf(TariffUnknownError);
  });

  it("часовой пояс берёт у станции, если тариф своего не назвал", async () => {
    await upsertLocation({ hubId: HUB, party: PARTY, location: location() }, OPEN_ENV);
    await upsertTariff({ ...TARIFF_INPUT, timeZone: undefined }, PARTY, OPEN_ENV, {
      fallbackTimeZone: "Europe/Bratislava",
    });

    const tariff = await readTariffForConnector(
      { hubId: HUB, evseId: "SK*ABC*E1001", connectorId: "1" },
      OPEN_ENV,
    );
    expect(tariff.timeZone).toBe("Europe/Bratislava");
  });

  it("непонятный тариф в каталог не кладётся вовсе", async () => {
    await expect(
      upsertTariff({ ...TARIFF_INPUT, currency: "euro" }, PARTY, OPEN_ENV),
    ).rejects.toBeInstanceOf(TariffNotUnderstoodError);
    expect(await prisma.roamingTariff.count({ where: { hubId: HUB } })).toBe(0);
  });

  it("снятый с публикации тариф не отдаётся как действующий", async () => {
    await upsertLocation({ hubId: HUB, party: PARTY, location: location() }, OPEN_ENV);
    await upsertTariff(TARIFF_INPUT, PARTY, OPEN_ENV);
    await prisma.roamingTariff.updateMany({
      where: { hubId: HUB, tariffId: "TAR-DC" },
      data: { removedAt: new Date() },
    });

    await expect(
      readTariffForConnector(
        { hubId: HUB, evseId: "SK*ABC*E1001", connectorId: "1" },
        OPEN_ENV,
      ),
    ).rejects.toBeInstanceOf(TariffUnknownError);
  });
});

describe("тариф точки — для итоговой записи, в которой разъёма нет", () => {
  // В итоговой записи OICP разъём не называется вовсе: только EvseID. Поэтому
  // цена итога ищется по точке, и ищется осторожно.
  const TWO_CONNECTORS = location({
    evses: [
      {
        evseId: "SK*ABC*E1001",
        status: "AVAILABLE",
        maxPowerKw: 150,
        connectors: [
          {
            connectorId: "1",
            standard: "IEC_62196_T2_COMBO",
            format: "CABLE",
            powerType: "DC",
            maxPowerKw: 150,
            tariffIds: ["TAR-DC"],
          },
          {
            connectorId: "2",
            standard: "CHADEMO",
            format: "CABLE",
            powerType: "DC",
            maxPowerKw: 50,
            tariffIds: ["TAR-DC"],
          },
        ],
      },
    ],
  });

  it("один тариф на все разъёмы точки — он и отдаётся", async () => {
    await upsertLocation({ hubId: HUB, party: PARTY, location: TWO_CONNECTORS }, OPEN_ENV);
    await upsertTariff(TARIFF_INPUT, PARTY, OPEN_ENV);

    const tariff = await readTariffForEvse({ hubId: HUB, evseId: "SK*ABC*E1001" }, OPEN_ENV);
    expect(tariff.id).toBe("TAR-DC");
  });

  it("разные тарифы у разъёмов — TariffAmbiguousError: цена итога пошла бы наугад", async () => {
    const mixed = structuredClone(TWO_CONNECTORS);
    mixed.evses[0].connectors[1].tariffIds = ["TAR-AC"];
    await upsertLocation({ hubId: HUB, party: PARTY, location: mixed }, OPEN_ENV);
    await upsertTariff(TARIFF_INPUT, PARTY, OPEN_ENV);
    await upsertTariff({ ...TARIFF_INPUT, tariffId: "TAR-AC" }, PARTY, OPEN_ENV);

    await expect(
      readTariffForEvse({ hubId: HUB, evseId: "SK*ABC*E1001" }, OPEN_ENV),
    ).rejects.toBeInstanceOf(TariffAmbiguousError);
  });

  it("снятый разъём в счёт не идёт", async () => {
    const mixed = structuredClone(TWO_CONNECTORS);
    mixed.evses[0].connectors[1].tariffIds = ["TAR-AC"];
    await upsertLocation({ hubId: HUB, party: PARTY, location: mixed }, OPEN_ENV);
    await upsertTariff(TARIFF_INPUT, PARTY, OPEN_ENV);
    await upsertTariff({ ...TARIFF_INPUT, tariffId: "TAR-AC" }, PARTY, OPEN_ENV);
    // Второй разъём ушёл из выгрузки: остался один, и неясности больше нет.
    await upsertLocation({ hubId: HUB, party: PARTY, location: location() }, OPEN_ENV);

    const tariff = await readTariffForEvse({ hubId: HUB, evseId: "SK*ABC*E1001" }, OPEN_ENV);
    expect(tariff.id).toBe("TAR-DC");
  });

  it("тарифа нет ни у одного разъёма — TariffUnknownError", async () => {
    await upsertLocation({ hubId: HUB, party: PARTY, location: TWO_CONNECTORS }, OPEN_ENV);
    await expect(
      readTariffForEvse({ hubId: HUB, evseId: "SK*ABC*E1001" }, OPEN_ENV),
    ).rejects.toBeInstanceOf(TariffUnknownError);
  });

  it("точки нет в каталоге — UnknownEvseError", async () => {
    await expect(
      readTariffForEvse({ hubId: HUB, evseId: "SK*ABC*E9999" }, OPEN_ENV),
    ).rejects.toBeInstanceOf(UnknownEvseError);
  });
});

describe("приём каталога частями", () => {
  const OTHER = { ...PARTY, countryCode: "CZ", partyId: "XYZ", name: "Druhá sieť" };

  it("выгрузка одной стороны не снимает станции другой", async () => {
    // Настоящий Hubject отдаёт сотни операторов в одном ответе, и приём шёл по
    // стороне: уборка без фильтра по стороне оставляла в каталоге последнюю.
    await syncLocations({ hubId: HUB, party: PARTY, locations: [location()] }, OPEN_ENV);
    await syncLocations(
      { hubId: HUB, party: OTHER, locations: [location({ locationId: "LOC-CZ" })] },
      OPEN_ENV,
    );

    const rows = await prisma.roamingLocation.findMany({ where: { hubId: HUB } });
    expect(rows).toHaveLength(2);
    expect(rows.filter((r) => r.removedAt === null)).toHaveLength(2);
  });

  it("без уборки точек станция, пришедшая двумя пачками, не теряет первую", async () => {
    const batchOne = location({ evses: [location().evses[0]] });
    const batchTwo = location({
      evses: [{ evseId: "SK*ABC*E1002", status: "AVAILABLE", connectors: [] }],
    });

    await upsertLocation({ hubId: HUB, party: PARTY, location: batchOne }, OPEN_ENV, undefined, {
      sweepEvses: false,
    });
    await upsertLocation({ hubId: HUB, party: PARTY, location: batchTwo }, OPEN_ENV, undefined, {
      sweepEvses: false,
    });

    const evses = await prisma.roamingEvse.findMany({ where: { hubId: HUB } });
    expect(evses).toHaveLength(2);
    expect(evses.filter((e) => e.removedAt === null)).toHaveLength(2);
  });

  it("с уборкой точек (как было) вторая пачка снимает точки первой", async () => {
    await upsertLocation(
      { hubId: HUB, party: PARTY, location: location({ evses: [location().evses[0]] }) },
      OPEN_ENV,
    );
    await upsertLocation(
      {
        hubId: HUB,
        party: PARTY,
        location: location({
          evses: [{ evseId: "SK*ABC*E1002", status: "AVAILABLE", connectors: [] }],
        }),
      },
      OPEN_ENV,
    );

    const first = await prisma.roamingEvse.findFirst({
      where: { hubId: HUB, evseId: "SK*ABC*E1001" },
    });
    expect(first?.removedAt).toBeInstanceOf(Date);
  });

  it("уборка снимает всё, чего прогон не подтвердил, и не трогает подтверждённое", async () => {
    await upsertLocation({ hubId: HUB, party: PARTY, location: location() }, OPEN_ENV);
    await upsertLocation(
      {
        hubId: HUB,
        party: OTHER,
        location: location({
          locationId: "LOC-CZ",
          evses: [
            {
              evseId: "CZ*XYZ*E1",
              status: "AVAILABLE",
              connectors: [
                { connectorId: "1", standard: "IEC_62196_T2", format: "SOCKET", powerType: "AC_3_PHASE" },
              ],
            },
          ],
        }),
      },
      OPEN_ENV,
    );

    // Прогон начался; в нём подтвердилась только первая станция.
    const since = new Date();
    await new Promise((resolve) => setTimeout(resolve, 5));
    await upsertLocation({ hubId: HUB, party: PARTY, location: location() }, OPEN_ENV, undefined, {
      sweepEvses: false,
    });

    const swept = await sweepCatalogue({ hubId: HUB, since }, OPEN_ENV);
    expect(swept).toMatchObject({ locations: 1, evses: 1, connectors: 1 });

    const alive = await prisma.roamingLocation.findFirst({
      where: { hubId: HUB, locationId: "LOC-1" },
    });
    const gone = await prisma.roamingLocation.findFirst({
      where: { hubId: HUB, locationId: "LOC-CZ" },
    });
    expect(alive?.removedAt).toBeNull();
    expect(gone?.removedAt).toBeInstanceOf(Date);
    // Точки и разъёмы снятой станции тоже сняты: иначе карта показала бы
    // свободный разъём станции, которой у оператора больше нет.
    const goneEvse = await prisma.roamingEvse.findFirst({
      where: { hubId: HUB, locationRowId: gone?.id },
    });
    expect(goneEvse?.removedAt).toBeInstanceOf(Date);
  });

  it("вторая уборка подряд ничего не меняет", async () => {
    await upsertLocation({ hubId: HUB, party: PARTY, location: location() }, OPEN_ENV);
    const since = new Date(Date.now() + 1000);

    const first = await sweepCatalogue({ hubId: HUB, since }, OPEN_ENV);
    const second = await sweepCatalogue({ hubId: HUB, since }, OPEN_ENV);

    expect(first.locations).toBe(1);
    expect(second).toMatchObject({ locations: 0, evses: 0, connectors: 0 });
  });

  it("уборка за гейтом", async () => {
    await expect(sweepCatalogue({ hubId: HUB, since: new Date() }, {})).rejects.toBeInstanceOf(
      FeatureClosedError,
    );
  });
});

describe("пачечный приём станций", () => {
  function many(count: number, over: Partial<CatalogueLocation> = {}): CatalogueLocation[] {
    return Array.from({ length: count }, (_, i) =>
      location({
        locationId: `LOC-B${i}`,
        evses: [
          {
            evseId: `SK*ABC*B${i}`,
            status: "AVAILABLE",
            connectors: [
              { connectorId: "1", standard: "IEC_62196_T2", format: "SOCKET", powerType: "AC_3_PHASE" },
            ],
          },
        ],
        ...over,
      }),
    );
  }

  it("принимает пачку станций целиком", async () => {
    const out = await applyCatalogueBatch(
      { hubId: HUB, party: PARTY, locations: many(25) },
      OPEN_ENV,
    );

    expect(out).toMatchObject({ locations: 25, evses: 25 });
    expect(await prisma.roamingLocation.count({ where: { hubId: HUB } })).toBe(25);
    expect(await prisma.roamingEvse.count({ where: { hubId: HUB } })).toBe(25);
    expect(await prisma.roamingConnector.count({ where: { evse: { hubId: HUB } } })).toBe(25);
  });

  it("сторону заводит один раз на всю пачку", async () => {
    await applyCatalogueBatch({ hubId: HUB, party: PARTY, locations: many(10) }, OPEN_ENV);
    await applyCatalogueBatch(
      { hubId: HUB, party: PARTY, locations: many(10) },
      OPEN_ENV,
      undefined,
      { partyCache: new Map() },
    );

    expect(await prisma.roamingParty.count({ where: { hubId: HUB } })).toBe(1);
  });

  it("две записи одного двора в пачке дают одну станцию с двумя точками", async () => {
    const twin = [
      location({
        locationId: "LOC-TWIN",
        evses: [{ evseId: "SK*ABC*T1", status: "AVAILABLE", connectors: [] }],
      }),
      location({
        locationId: "LOC-TWIN",
        evses: [{ evseId: "SK*ABC*T2", status: "AVAILABLE", connectors: [] }],
      }),
    ];

    const out = await applyCatalogueBatch({ hubId: HUB, party: PARTY, locations: twin }, OPEN_ENV);

    expect(out.locations).toBe(1);
    const rows = await prisma.roamingLocation.findMany({
      where: { hubId: HUB },
      include: { evses: true },
    });
    expect(rows).toHaveLength(1);
    expect(rows[0].evses.map((e) => e.evseId).sort()).toEqual(["SK*ABC*T1", "SK*ABC*T2"]);
  });

  it("кеш стороны помнит её между пачками и не заводит второй строки", async () => {
    const cache = new Map();
    await applyCatalogueBatch({ hubId: HUB, party: PARTY, locations: many(3) }, OPEN_ENV, undefined, {
      partyCache: cache,
    });
    expect(cache.size).toBe(1);

    await applyCatalogueBatch({ hubId: HUB, party: PARTY, locations: many(3) }, OPEN_ENV, undefined, {
      partyCache: cache,
    });
    expect(await prisma.roamingParty.count({ where: { hubId: HUB } })).toBe(1);
  });

  it("кеш не путает стороны: у каждой своя строка", async () => {
    const cache = new Map();
    const other = { ...PARTY, countryCode: "CZ", partyId: "XYZ", name: "Druhá sieť" };

    await applyCatalogueBatch({ hubId: HUB, party: PARTY, locations: many(2) }, OPEN_ENV, undefined, {
      partyCache: cache,
    });
    await applyCatalogueBatch(
      {
        hubId: HUB,
        party: other,
        locations: [location({ locationId: "LOC-CZ-1", evses: [{ evseId: "CZ*XYZ*B1", status: "AVAILABLE", connectors: [] }] })],
      },
      OPEN_ENV,
      undefined,
      { partyCache: cache },
    );

    const parties = await prisma.roamingParty.findMany({ where: { hubId: HUB } });
    expect(parties.map((p) => p.partyId).sort()).toEqual(["ABC", "XYZ"]);
    const czech = await prisma.roamingLocation.findFirst({
      where: { hubId: HUB, locationId: "LOC-CZ-1" },
      include: { party: true },
    });
    expect(czech?.party.partyId).toBe("XYZ");
  });

  it("пачечный приём за гейтом", async () => {
    await expect(
      applyCatalogueBatch({ hubId: HUB, party: PARTY, locations: many(1) }, {}),
    ).rejects.toBeInstanceOf(FeatureClosedError);
  });

  it("без уборки точек пачка не снимает точки прошлой пачки", async () => {
    await applyCatalogueBatch(
      {
        hubId: HUB,
        party: PARTY,
        locations: [
          location({ locationId: "LOC-P", evses: [{ evseId: "SK*ABC*P1", status: "AVAILABLE", connectors: [] }] }),
        ],
      },
      OPEN_ENV,
      undefined,
      { sweepEvses: false },
    );
    await applyCatalogueBatch(
      {
        hubId: HUB,
        party: PARTY,
        locations: [
          location({ locationId: "LOC-P", evses: [{ evseId: "SK*ABC*P2", status: "AVAILABLE", connectors: [] }] }),
        ],
      },
      OPEN_ENV,
      undefined,
      { sweepEvses: false },
    );

    const evses = await prisma.roamingEvse.findMany({ where: { hubId: HUB } });
    expect(evses.filter((e) => e.removedAt === null)).toHaveLength(2);
  });
});
