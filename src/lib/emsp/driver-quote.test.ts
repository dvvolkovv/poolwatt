import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";

import { type CatalogueLocation, upsertLocation, upsertTariff } from "./catalogue";
import { quoteForConnector } from "./driver-quote";

const HUB = "driver-quote-test";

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

const location: CatalogueLocation = {
  locationId: "LOC-Q",
  name: "Centrum",
  address: "Hlavná 1",
  city: "Bratislava",
  countryCode: "SK",
  latitude: 48.1486,
  longitude: 17.1077,
  timeZone: "Europe/Bratislava",
  evses: [
    {
      evseId: "SK*ABC*E5001",
      status: "AVAILABLE",
      maxPowerKw: 150,
      connectors: [
        {
          connectorId: "1",
          standard: "IEC_62196_T2_COMBO",
          format: "CABLE",
          powerType: "DC",
          maxPowerKw: 150,
          tariffIds: ["TAR-Q"],
        },
        {
          connectorId: "2",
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

const TARIFF = {
  hubId: HUB,
  tariffId: "TAR-Q",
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

beforeEach(async () => {
  await cleanup();
  await upsertTariff(TARIFF, PARTY, OPEN_ENV);
  await upsertLocation({ hubId: HUB, party: PARTY, location }, OPEN_ENV);
});
afterAll(cleanup);

const call = (connectorId: string, env: Record<string, string | undefined> = OPEN_ENV) =>
  quoteForConnector({ hubId: HUB, evseId: "SK*ABC*E5001", connectorId, targetKwh: 30 }, env);

describe("quoteForConnector", () => {
  it("закрытый гейт — расчёта нет и названа причина", async () => {
    expect(await call("1", {})).toEqual({ ok: false, code: "HUB_CLOSED" });
  });

  it("неизвестная точка — своя причина", async () => {
    const out = await quoteForConnector(
      { hubId: HUB, evseId: "SK*ABC*E9999", connectorId: "1" },
      OPEN_ENV,
    );
    expect(out).toEqual({ ok: false, code: "EVSE_UNKNOWN" });
  });

  it("разъём без тарифа — старт запрещён, и это сказано отдельно", async () => {
    expect(await call("2")).toEqual({ ok: false, code: "TARIFF_UNKNOWN" });
  });

  it("с базовой ставкой владельца расчёт считается", async () => {
    const out = await call("1");
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    // 30 кВт·ч × 0,59 = 17,70; базовая наценка 18 % = 3,19; итого 20,89.
    expect(out.quote.cpoTotal).toBe(17.7);
    expect(out.quote.markupTotal).toBe(3.19);
    expect(out.quote.total).toBe(20.89);
  });

  it("без правил наценки расчёт не выдаётся вовсе", async () => {
    const out = await quoteForConnector(
      { hubId: HUB, evseId: "SK*ABC*E5001", connectorId: "1", targetKwh: 30 },
      OPEN_ENV,
      prisma,
      () => null,
    );
    expect(out).toEqual({ ok: false, code: "MARKUP_NOT_SET" });
  });

  it("с наценкой расчёт считается и помнит мощность разъёма", async () => {
    const out = await quoteForConnector(
      { hubId: HUB, evseId: "SK*ABC*E5001", connectorId: "1", targetKwh: 30 },
      OPEN_ENV,
      prisma,
      () => ({ percent: 10 }),
    );
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    // 30 кВт·ч × 0,59 = 17,70; наценка 10 % = 1,77; итого 19,47.
    expect(out.quote.cpoTotal).toBe(17.7);
    expect(out.quote.markupTotal).toBe(1.77);
    expect(out.quote.total).toBe(19.47);
    expect(out.quote.durationKnown).toBe(true);
    expect(out.connector.maxPowerKw).toBe(150);
    expect(out.location.name).toBe("Centrum");
  });
});
