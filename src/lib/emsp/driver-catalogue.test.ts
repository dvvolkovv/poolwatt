import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";

import { type CatalogueLocation, upsertLocation, upsertTariff } from "./catalogue";
import { parseDriverFilters } from "./driver-filters";
import { findRoamingEvse, readRoamingLocation, readRoamingMap } from "./driver-catalogue";

const HUB = "driver-catalogue-test";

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

const OTHER_PARTY = { ...PARTY, partyId: "XYZ", name: "Druhá sieť" };

/** Прямоугольник вокруг Братиславы. */
const BBOX = { minLng: 17.0, minLat: 48.1, maxLng: 17.2, maxLat: 48.2 };

const FILTERS = parseDriverFilters(new URLSearchParams(""));

const fast: CatalogueLocation = {
  locationId: "LOC-FAST",
  name: "Bratislava Centrum",
  address: "Hlavná 1",
  city: "Bratislava",
  postalCode: "81101",
  countryCode: "SK",
  latitude: 48.148598,
  longitude: 17.107748,
  timeZone: "Europe/Bratislava",
  photos: ["https://cpo.example/photo.jpg"],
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
    {
      evseId: "SK*ABC*E1002",
      status: "OCCUPIED",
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
};

const slow: CatalogueLocation = {
  locationId: "LOC-SLOW",
  name: "Petržalka",
  address: "Einsteinova 7",
  city: "Bratislava",
  postalCode: "85101",
  countryCode: "SK",
  latitude: 48.133,
  longitude: 17.105,
  timeZone: "Europe/Bratislava",
  evses: [
    {
      evseId: "SK*XYZ*E2001",
      status: "OCCUPIED",
      maxPowerKw: 22,
      connectors: [
        {
          connectorId: "1",
          standard: "IEC_62196_T2",
          format: "SOCKET",
          powerType: "AC_3_PHASE",
          maxPowerKw: 22,
          tariffIds: [],
        },
      ],
    },
  ],
};

const faraway: CatalogueLocation = {
  ...slow,
  locationId: "LOC-FAR",
  name: "Košice",
  city: "Košice",
  latitude: 48.716,
  longitude: 21.261,
  evses: [{ ...slow.evses[0], evseId: "SK*XYZ*E3001" }],
};

const TARIFF = {
  hubId: HUB,
  tariffId: "TAR-DC",
  currency: "EUR",
  timeZone: "Europe/Bratislava",
  elements: [{ priceComponents: [{ type: "ENERGY", price: 0.59, vat: 20, stepSize: 1 }] }],
};

async function cleanup() {
  await prisma.roamingConnector.deleteMany({ where: { evse: { hubId: HUB } } });
  await prisma.roamingEvse.deleteMany({ where: { hubId: HUB } });
  await prisma.roamingLocation.deleteMany({ where: { hubId: HUB } });
  await prisma.roamingTariff.deleteMany({ where: { hubId: HUB } });
  await prisma.roamingParty.deleteMany({ where: { hubId: HUB } });
}

async function seed() {
  await upsertTariff(TARIFF, PARTY, OPEN_ENV);
  await upsertLocation({ hubId: HUB, party: PARTY, location: fast }, OPEN_ENV);
  await upsertLocation({ hubId: HUB, party: OTHER_PARTY, location: slow }, OPEN_ENV);
  await upsertLocation({ hubId: HUB, party: OTHER_PARTY, location: faraway }, OPEN_ENV);
}

beforeEach(async () => {
  await cleanup();
  await seed();
});
afterAll(cleanup);

const map = (filters = FILTERS) => readRoamingMap({ hubId: HUB, bbox: BBOX, filters }, OPEN_ENV);

describe("readRoamingMap", () => {
  it("отдаёт станции прямоугольника и не отдаёт дальние", async () => {
    const found = await map();
    expect(found.map((x) => x.locationId).sort()).toEqual(["LOC-FAST", "LOC-SLOW"]);
  });

  it("снятую хабом станцию на карту не кладёт", async () => {
    await prisma.roamingLocation.updateMany({
      where: { hubId: HUB, locationId: "LOC-SLOW" },
      data: { removedAt: new Date() },
    });
    const found = await map();
    expect(found.map((x) => x.locationId)).toEqual(["LOC-FAST"]);
  });

  it("считает, сколько разъёмов свободно из скольких", async () => {
    const found = await map();
    const station = found.find((x) => x.locationId === "LOC-FAST")!;
    expect([station.availableCount, station.evseCount]).toEqual([1, 2]);
  });

  it("станция без действующего тарифа помечена", async () => {
    const found = await map();
    expect(found.find((x) => x.locationId === "LOC-FAST")!.hasTariff).toBe(true);
    expect(found.find((x) => x.locationId === "LOC-SLOW")!.hasTariff).toBe(false);
  });

  it("фильтр по стандарту разъёма", async () => {
    const found = await map(parseDriverFilters(new URLSearchParams("connector=CHADEMO")));
    expect(found).toHaveLength(0);
  });

  it("фильтр по мощности от 50 оставляет только быструю", async () => {
    const found = await map(parseDriverFilters(new URLSearchParams("powerMin=50")));
    expect(found.map((x) => x.locationId)).toEqual(["LOC-FAST"]);
  });

  it("«только свободные» убирает станцию без свободных разъёмов", async () => {
    const found = await map(parseDriverFilters(new URLSearchParams("free=1")));
    expect(found.map((x) => x.locationId)).toEqual(["LOC-FAST"]);
  });

  it("фильтр по сети CPO", async () => {
    const found = await map(parseDriverFilters(new URLSearchParams("operator=SK*XYZ")));
    expect(found.map((x) => x.locationId)).toEqual(["LOC-SLOW"]);
  });

  it("у каждой станции виден возраст статуса", async () => {
    const found = await map();
    expect(found[0].freshness.known).toBe(true);
  });

  it("фильтр «оплата в PLWT» при закрытом удержании PLWT не оставляет ничего", async () => {
    const found = await map(parseDriverFilters(new URLSearchParams("plwt=1")));
    expect(found).toEqual([]);
  });

  it("закрытый гейт отдаёт пустую карту, а не падение", async () => {
    const found = await readRoamingMap({ hubId: HUB, bbox: BBOX, filters: FILTERS }, {});
    expect(found).toEqual([]);
  });
});

describe("readRoamingLocation", () => {
  it("карточка отдаёт оператора, адрес, пояс, фото и разъёмы", async () => {
    const row = await prisma.roamingLocation.findFirstOrThrow({
      where: { hubId: HUB, locationId: "LOC-FAST" },
    });
    const card = await readRoamingLocation(row.id, OPEN_ENV);
    expect(card).not.toBeNull();
    expect(card!.operator.name).toBe("Testovacia sieť");
    expect(card!.address).toBe("Hlavná 1");
    expect(card!.timeZone).toBe("Europe/Bratislava");
    expect(card!.photos).toEqual(["https://cpo.example/photo.jpg"]);
    expect(card!.evses).toHaveLength(2);
  });

  it("у разъёма с тарифом видна цена за кВт·ч, у второго — пусто", async () => {
    const fastRow = await prisma.roamingLocation.findFirstOrThrow({
      where: { hubId: HUB, locationId: "LOC-FAST" },
    });
    const slowRow = await prisma.roamingLocation.findFirstOrThrow({
      where: { hubId: HUB, locationId: "LOC-SLOW" },
    });
    const withTariff = await readRoamingLocation(fastRow.id, OPEN_ENV);
    const without = await readRoamingLocation(slowRow.id, OPEN_ENV);
    expect(withTariff!.evses[0].connectors[0].energyPrice).toEqual({
      amount: 0.59,
      currency: "EUR",
    });
    expect(without!.evses[0].connectors[0].energyPrice).toBeNull();
  });

  it("снятой станции нет", async () => {
    const row = await prisma.roamingLocation.findFirstOrThrow({
      where: { hubId: HUB, locationId: "LOC-SLOW" },
    });
    await prisma.roamingLocation.update({
      where: { id: row.id },
      data: { removedAt: new Date() },
    });
    expect(await readRoamingLocation(row.id, OPEN_ENV)).toBeNull();
  });

  it("закрытый гейт отдаёт пусто, а не падение", async () => {
    const row = await prisma.roamingLocation.findFirstOrThrow({
      where: { hubId: HUB, locationId: "LOC-FAST" },
    });
    expect(await readRoamingLocation(row.id, {})).toBeNull();
  });
});

describe("findRoamingEvse", () => {
  it("по EVSE ID возвращает станцию и точку", async () => {
    const found = await findRoamingEvse("SK*ABC*E1001", OPEN_ENV);
    expect(found!.evse.evseId).toBe("SK*ABC*E1001");
    expect(found!.location.locationId).toBe("LOC-FAST");
  });

  it("неизвестный EVSE ID — пусто", async () => {
    expect(await findRoamingEvse("SK*ABC*E9999", OPEN_ENV)).toBeNull();
  });

  it("снятая точка не находится", async () => {
    await prisma.roamingEvse.updateMany({
      where: { hubId: HUB, evseId: "SK*ABC*E1001" },
      data: { removedAt: new Date() },
    });
    expect(await findRoamingEvse("SK*ABC*E1001", OPEN_ENV)).toBeNull();
  });

  it("закрытый гейт отдаёт пусто", async () => {
    expect(await findRoamingEvse("SK*ABC*E1001", {})).toBeNull();
  });
});
