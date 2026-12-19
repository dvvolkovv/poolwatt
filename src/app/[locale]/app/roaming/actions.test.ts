// Старт, стоп и спор по роуминговому сеансу. Проверяется главное: пока хаб,
// наценка и эквайринг закрыты, ни одно нажатие не заводит ни сеанса, ни
// списания — и каждому отказу есть своё слово.

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "@/lib/prisma";

let mockUserId: string | null = null;
vi.mock("@/lib/auth", () => ({
  auth: vi.fn(async () => (mockUserId ? { user: { id: mockUserId } } : null)),
}));

import { disputeRoamingSession, startRoamingSession, stopRoamingSession } from "./actions";

const PREFIX = "test_roamact_";
const HUB = "hubject";
const LOCATION_ID = "test-roamact-LOC";
const EVSE_ID = "SK*RMA*E1001";

const OPEN = {
  HUB_ROAMING: "open",
  EMSP_PROVIDER_ID: "SK-PWT",
  HUB_OICP_URL: "https://service.hubject.com",
  HUB_OICP_TOKEN: "secret-token",
};

let mine = "";
let theirs = "";
let liveSessionId = "";
let settledSessionId = "";

async function cleanup() {
  await prisma.roamingDispute.deleteMany({
    where: { user: { username: { startsWith: PREFIX } } },
  });
  await prisma.roamingCdr.deleteMany({ where: { hubId: HUB, cdrId: { startsWith: PREFIX } } });
  await prisma.roamingSession.deleteMany({
    where: { hubId: HUB, sessionId: { startsWith: PREFIX } },
  });
  await prisma.roamingConnector.deleteMany({ where: { evse: { evseId: EVSE_ID } } });
  await prisma.roamingEvse.deleteMany({ where: { evseId: EVSE_ID } });
  await prisma.roamingLocation.deleteMany({ where: { locationId: LOCATION_ID } });
  await prisma.roamingTariff.deleteMany({ where: { hubId: HUB, tariffId: `${PREFIX}TAR` } });
  await prisma.roamingParty.deleteMany({ where: { hubId: HUB, partyId: "RMA" } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

const form = (fields: Record<string, string>) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return fd;
};

beforeEach(async () => {
  await cleanup();
  vi.unstubAllEnvs();

  mine = (await prisma.user.create({ data: { username: `${PREFIX}mine` } })).id;
  theirs = (await prisma.user.create({ data: { username: `${PREFIX}theirs` } })).id;
  mockUserId = mine;

  const party = await prisma.roamingParty.create({
    data: { hubId: HUB, countryCode: "SK", partyId: "RMA", role: "CPO", name: "Sieť" },
  });
  await prisma.roamingTariff.create({
    data: {
      hubId: HUB,
      partyRowId: party.id,
      tariffId: `${PREFIX}TAR`,
      currency: "EUR",
      timeZone: "Europe/Bratislava",
      elements: [{ priceComponents: [{ type: "ENERGY", price: 0.59, vat: 20, stepSize: 1 }] }],
    },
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
        create: [
          {
            connectorId: "1",
            standard: "IEC_62196_T2_COMBO",
            format: "CABLE",
            powerType: "DC",
            maxPowerKw: 150,
            tariffIds: [`${PREFIX}TAR`],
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
    },
  });

  liveSessionId = (
    await prisma.roamingSession.create({
      data: {
        hubId: HUB,
        sessionId: `${PREFIX}LIVE`,
        evseId: EVSE_ID,
        userId: mine,
        status: "CHARGING",
        currency: "EUR",
        holdAmount: 40,
        startedAt: new Date(),
        lastSeenAt: new Date(),
      },
    })
  ).id;

  const settled = await prisma.roamingSession.create({
    data: {
      hubId: HUB,
      sessionId: `${PREFIX}SETTLED`,
      evseId: EVSE_ID,
      userId: mine,
      status: "SETTLED",
      currency: "EUR",
      holdAmount: 15,
    },
  });
  settledSessionId = settled.id;
  await prisma.roamingCdr.create({
    data: {
      hubId: HUB,
      cdrId: `${PREFIX}CDR`,
      sessionRowId: settled.id,
      evseId: EVSE_ID,
      currency: "EUR",
      totalEnergyKwh: 21.5,
      totalTimeSec: 3600,
      cpoTotal: 9.15,
      periods: [],
      startedAt: new Date(),
      endedAt: new Date(),
    },
  });
});

afterAll(async () => {
  vi.unstubAllEnvs();
  await cleanup();
});

const started = () =>
  prisma.roamingSession.count({ where: { hubId: HUB, sessionId: { startsWith: `${PREFIX}NEW` } } });

const start = (over: Record<string, string> = {}) =>
  startRoamingSession(
    form({ evseId: EVSE_ID, connectorId: "1", kwh: "30", idempotencyKey: "k-1", ...over }),
  );

describe("startRoamingSession", () => {
  it("гостю отказывает", async () => {
    mockUserId = null;
    expect(await start()).toEqual({ ok: false, code: "UNAUTHENTICATED" });
    expect(await started()).toBe(0);
  });

  it("без ключа идемпотентности не начинает вовсе", async () => {
    for (const [k, v] of Object.entries(OPEN)) vi.stubEnv(k, v);
    expect(await start({ idempotencyKey: "" })).toEqual({ ok: false, code: "NO_IDEMPOTENCY_KEY" });
    expect(await started()).toBe(0);
  });

  it("хаб не подключён — так и сказано", async () => {
    expect(await start()).toEqual({ ok: false, code: "HUB_CLOSED" });
    expect(await started()).toBe(0);
  });

  it("хаб открыт, а эквайринг закрыт — своя причина", async () => {
    for (const [k, v] of Object.entries(OPEN)) vi.stubEnv(k, v);
    expect(await start()).toEqual({ ok: false, code: "ACQUIRING_CLOSED" });
    expect(await started()).toBe(0);
  });

  it("эквайринг включён, а исполнителя нет — тоже отказ, и другой", async () => {
    for (const [k, v] of Object.entries(OPEN)) vi.stubEnv(k, v);
    vi.stubEnv("CRYPTO_ACQUIRING", "true");
    expect(await start()).toEqual({ ok: false, code: "ACQUIRING_NOT_BUILT" });
    expect(await started()).toBe(0);
  });
});

describe("stopRoamingSession", () => {
  it("гостю отказывает", async () => {
    mockUserId = null;
    expect(await stopRoamingSession(liveSessionId)).toEqual({ ok: false, code: "UNAUTHENTICATED" });
  });

  it("чужой сеанс для водителя не существует", async () => {
    mockUserId = theirs;
    expect(await stopRoamingSession(liveSessionId)).toEqual({ ok: false, code: "NOT_FOUND" });
  });

  it("закрытый хаб остановить чужую станцию не даёт: команды некому отправить", async () => {
    expect(await stopRoamingSession(liveSessionId)).toEqual({ ok: false, code: "HUB_CLOSED" });
  });

  it("законченный сеанс остановить нельзя", async () => {
    for (const [k, v] of Object.entries(OPEN)) vi.stubEnv(k, v);
    expect(await stopRoamingSession(settledSessionId)).toEqual({
      ok: false,
      code: "NOT_LIVE",
    });
  });
});

describe("disputeRoamingSession", () => {
  const dispute = (id: string, over: Record<string, string> = {}) =>
    disputeRoamingSession(form({ sessionId: id, reason: "AMOUNT", comment: "дорого", ...over }));

  it("гостю отказывает", async () => {
    mockUserId = null;
    expect(await dispute(settledSessionId)).toEqual({ ok: false, code: "UNAUTHENTICATED" });
  });

  it("чужой сеанс оспорить нельзя", async () => {
    mockUserId = theirs;
    expect(await dispute(settledSessionId)).toEqual({ ok: false, code: "NOT_FOUND" });
  });

  it("без итоговой записи спорить не о чем", async () => {
    expect(await dispute(liveSessionId)).toEqual({ ok: false, code: "NO_CDR" });
  });

  it("спор заводится и помнит номер записи оператора", async () => {
    const out = await dispute(settledSessionId);
    expect(out.ok).toBe(true);
    const row = await prisma.roamingDispute.findUniqueOrThrow({
      where: { sessionRowId: settledSessionId },
    });
    expect(row.cdrId).toBe(`${PREFIX}CDR`);
    expect(row.status).toBe("OPEN");
    expect(row.userId).toBe(mine);
  });

  it("второе нажатие второго спора не заводит", async () => {
    await dispute(settledSessionId);
    const second = await dispute(settledSessionId);
    expect(second).toEqual({ ok: true, alreadyOpen: true });
    expect(
      await prisma.roamingDispute.count({ where: { sessionRowId: settledSessionId } }),
    ).toBe(1);
  });

  it("спор оставляет след в журнале", async () => {
    await dispute(settledSessionId);
    const audit = await prisma.auditLog.findFirst({
      where: { entity: "RoamingDispute", action: "roaming.dispute.opened" },
      orderBy: { at: "desc" },
    });
    expect(audit).not.toBeNull();
  });
});
