// Этап 1 единого ТЗ — три метода «приложение ↔ бэкенд», без которых экраны
// водителя не нарисовать: станции прямоугольника (карта тянет их при каждом
// сдвиге), точка по EVSE ID (сканер QR) и состояние сеанса (запасной опрос
// раз в 15 секунд, когда канал §15 молчит).

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";

const session = vi.fn();
vi.mock("@/lib/auth", () => ({ auth: () => session() }));

const PREFIX = "test_charging_";
const HUB = "hubject";
const LOCATION_ID = "test-charging-LOC-1";
const EVSE_ID = "SK*TCH*E1001";

const OPEN = {
  HUB_ROAMING: "open",
  EMSP_PROVIDER_ID: "SK-PWT",
  HUB_OICP_URL: "https://service.hubject.com",
  HUB_OICP_TOKEN: "secret-token",
};

let locations: typeof import("@/app/api/v1/charging/locations/route").GET;
let evse: typeof import("@/app/api/v1/charging/evse/[evseId]/route").GET;
let sessions: typeof import("@/app/api/v1/charging/sessions/[id]/route").GET;

let mine = "";
let theirs = "";
let sessionRowId = "";

async function wipe() {
  await prisma.roamingCdr.deleteMany({ where: { hubId: HUB, cdrId: { startsWith: PREFIX } } });
  await prisma.roamingSession.deleteMany({
    where: { hubId: HUB, sessionId: { startsWith: PREFIX } },
  });
  await prisma.roamingConnector.deleteMany({ where: { evse: { evseId: EVSE_ID } } });
  await prisma.roamingEvse.deleteMany({ where: { evseId: EVSE_ID } });
  await prisma.roamingLocation.deleteMany({ where: { locationId: LOCATION_ID } });
  await prisma.roamingParty.deleteMany({ where: { hubId: HUB, partyId: "TCH" } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

beforeAll(async () => {
  locations = (await import("@/app/api/v1/charging/locations/route")).GET;
  evse = (await import("@/app/api/v1/charging/evse/[evseId]/route")).GET;
  sessions = (await import("@/app/api/v1/charging/sessions/[id]/route")).GET;
});

beforeEach(async () => {
  await wipe();
  for (const [key, value] of Object.entries(OPEN)) vi.stubEnv(key, value);

  mine = (await prisma.user.create({ data: { username: `${PREFIX}mine` } })).id;
  theirs = (await prisma.user.create({ data: { username: `${PREFIX}theirs` } })).id;

  const party = await prisma.roamingParty.create({
    data: { hubId: HUB, countryCode: "SK", partyId: "TCH", role: "CPO", name: "Testovacia" },
  });
  const location = await prisma.roamingLocation.create({
    data: {
      hubId: HUB,
      partyRowId: party.id,
      locationId: LOCATION_ID,
      name: "Centrum",
      address: "Hlavná 1",
      city: "Bratislava",
      countryCode: "SK",
      latitude: 48.1486,
      longitude: 17.1077,
      timeZone: "Europe/Bratislava",
    },
  });
  await prisma.roamingEvse.create({
    data: {
      hubId: HUB,
      locationRowId: location.id,
      evseId: EVSE_ID,
      status: "AVAILABLE",
      statusAt: new Date(),
      maxPowerKw: 150,
      connectors: {
        create: {
          connectorId: "1",
          standard: "IEC_62196_T2_COMBO",
          format: "CABLE",
          powerType: "DC",
          maxPowerKw: 150,
        },
      },
    },
  });

  sessionRowId = (
    await prisma.roamingSession.create({
      data: {
        hubId: HUB,
        sessionId: `${PREFIX}S1`,
        evseId: EVSE_ID,
        userId: mine,
        status: "CHARGING",
        currency: "EUR",
        holdAmount: 40,
        energyKwh: 5,
        runningCost: 2,
        startedAt: new Date(),
        lastSeenAt: new Date(),
      },
    })
  ).id;

  session.mockReset();
  session.mockResolvedValue({ user: { id: mine, username: `${PREFIX}mine`, role: "USER" } });
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await wipe();
});

const BBOX = "bbox=17.0,48.1,17.2,48.2";

const locationsRequest = (query = BBOX) =>
  locations(new NextRequest(`http://localhost/api/v1/charging/locations?${query}`));

describe("GET /v1/charging/locations", () => {
  it("гостю отказывает", async () => {
    session.mockResolvedValue(null);
    expect((await locationsRequest()).status).toBe(401);
  });

  it("отдаёт станции прямоугольника", async () => {
    const body = await (await locationsRequest()).json();
    expect(body.locations.map((l: { locationId: string }) => l.locationId)).toEqual([LOCATION_ID]);
    expect(body.closed).toBe(false);
  });

  it("прямоугольник с мусором — отказ 400, а не вся база", async () => {
    expect((await locationsRequest("bbox=где-то,рядом")).status).toBe(400);
  });

  it("без прямоугольника — отказ 400", async () => {
    expect((await locationsRequest("")).status).toBe(400);
  });

  it("фильтры из адреса доходят до выборки", async () => {
    const body = await (await locationsRequest(`${BBOX}&connector=CHADEMO`)).json();
    expect(body.locations).toEqual([]);
  });

  it("закрытый гейт отдаёт пусто и говорит об этом", async () => {
    vi.stubEnv("HUB_ROAMING", "");
    const body = await (await locationsRequest()).json();
    expect(body).toMatchObject({ locations: [], closed: true });
  });
});

describe("GET /v1/charging/evse/[evseId]", () => {
  const call = (id: string) =>
    evse(new NextRequest(`http://localhost/api/v1/charging/evse/${encodeURIComponent(id)}`), {
      params: Promise.resolve({ evseId: id }),
    });

  it("гостю отказывает", async () => {
    session.mockResolvedValue(null);
    expect((await call(EVSE_ID)).status).toBe(401);
  });

  it("находит точку и станцию", async () => {
    const body = await (await call(EVSE_ID)).json();
    expect(body.evse.evseId).toBe(EVSE_ID);
    expect(body.location.locationId).toBe(LOCATION_ID);
  });

  it("слитную форму идентификатора понимает", async () => {
    const body = await (await call("sktche1001")).json();
    expect(body.evse.evseId).toBe(EVSE_ID);
  });

  it("неизвестная точка — 404", async () => {
    expect((await call("SK*TCH*E9999")).status).toBe(404);
  });

  it("не идентификатор точки — 400", async () => {
    expect((await call("4006381333931")).status).toBe(400);
  });
});

describe("GET /v1/charging/sessions/[id]", () => {
  const call = (id: string) =>
    sessions(new NextRequest(`http://localhost/api/v1/charging/sessions/${id}`), {
      params: Promise.resolve({ id }),
    });

  it("гостю отказывает", async () => {
    session.mockResolvedValue(null);
    expect((await call(sessionRowId)).status).toBe(401);
  });

  it("свой сеанс отдаёт состояние и долю удержания", async () => {
    const body = await (await call(sessionRowId)).json();
    expect(body.session.status).toBe("CHARGING");
    expect(body.session.holdUsedPercent).toBe(5);
  });

  it("чужой сеанс — 404, а не 403: его существование тоже сведения", async () => {
    session.mockResolvedValue({ user: { id: theirs, username: `${PREFIX}theirs`, role: "USER" } });
    expect((await call(sessionRowId)).status).toBe(404);
  });

  it("выдуманный идентификатор — 404", async () => {
    expect((await call("нет-такого")).status).toBe(404);
  });
});
