import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";

import {
  readActiveDriverSession,
  readDriverReceipt,
  readDriverSession,
  readDriverSessions,
} from "./driver-sessions";

const HUB = "driver-sessions-test";
const MARK = "driver-sessions-test";

let mine = "";
let theirs = "";

async function cleanup() {
  await prisma.roamingCdr.deleteMany({ where: { hubId: HUB } });
  await prisma.roamingSession.deleteMany({ where: { hubId: HUB } });
  await prisma.roamingConnector.deleteMany({ where: { evse: { hubId: HUB } } });
  await prisma.roamingEvse.deleteMany({ where: { hubId: HUB } });
  await prisma.roamingLocation.deleteMany({ where: { hubId: HUB } });
  await prisma.roamingParty.deleteMany({ where: { hubId: HUB } });
  await prisma.user.deleteMany({ where: { username: { startsWith: MARK } } });
}

async function seed() {
  const a = await prisma.user.create({ data: { username: `${MARK}-a` } });
  const b = await prisma.user.create({ data: { username: `${MARK}-b` } });
  mine = a.id;
  theirs = b.id;

  const party = await prisma.roamingParty.create({
    data: { hubId: HUB, countryCode: "SK", partyId: "ABC", role: "CPO", name: "Sieť" },
  });
  const location = await prisma.roamingLocation.create({
    data: {
      hubId: HUB,
      partyRowId: party.id,
      locationId: "LOC-1",
      name: "Centrum",
      address: "Hlavná 1",
      city: "Bratislava",
      countryCode: "SK",
      latitude: 48.1486,
      longitude: 17.1077,
      timeZone: "Europe/Bratislava",
    },
  });
  const evse = await prisma.roamingEvse.create({
    data: { hubId: HUB, locationRowId: location.id, evseId: "SK*ABC*E1001", status: "AVAILABLE" },
  });

  const settled = await prisma.roamingSession.create({
    data: {
      hubId: HUB,
      sessionId: "S-OLD",
      partyRowId: party.id,
      evseRowId: evse.id,
      evseId: evse.evseId,
      userId: mine,
      status: "SETTLED",
      currency: "EUR",
      holdAmount: 15,
      energyKwh: 21.5,
      quote: { markupTotal: 0.5, total: 9.65 },
      startedAt: new Date("2026-12-10T09:00:00.000Z"),
      endedAt: new Date("2026-12-10T10:00:00.000Z"),
      createdAt: new Date("2026-12-10T08:59:00.000Z"),
    },
  });
  await prisma.roamingCdr.create({
    data: {
      hubId: HUB,
      cdrId: "CDR-OLD",
      sessionRowId: settled.id,
      sessionId: "S-OLD",
      evseId: evse.evseId,
      currency: "EUR",
      totalEnergyKwh: 21.5,
      totalTimeSec: 3600,
      cpoTotal: 9.15,
      periods: [],
      breakdown: { currency: "EUR", cpoTotal: 9.15, vatAmount: null, lines: [] },
      startedAt: new Date("2026-12-10T09:00:00.000Z"),
      endedAt: new Date("2026-12-10T10:00:00.000Z"),
    },
  });

  await prisma.roamingSession.create({
    data: {
      hubId: HUB,
      sessionId: "S-LIVE",
      partyRowId: party.id,
      evseRowId: evse.id,
      evseId: evse.evseId,
      userId: mine,
      status: "CHARGING",
      currency: "EUR",
      holdAmount: 40,
      energyKwh: 5,
      startedAt: new Date("2026-12-19T09:00:00.000Z"),
      createdAt: new Date("2026-12-19T08:59:00.000Z"),
    },
  });

  await prisma.roamingSession.create({
    data: {
      hubId: HUB,
      sessionId: "S-FAILED",
      evseId: evse.evseId,
      userId: mine,
      status: "FAILED",
      currency: "EUR",
      createdAt: new Date("2026-12-15T08:00:00.000Z"),
    },
  });

  await prisma.roamingSession.create({
    data: {
      hubId: HUB,
      sessionId: "S-THEIRS",
      evseId: evse.evseId,
      userId: theirs,
      status: "CHARGING",
      currency: "EUR",
      createdAt: new Date("2026-12-19T09:30:00.000Z"),
    },
  });

  return { settledId: settled.id };
}

let settledId = "";

beforeEach(async () => {
  await cleanup();
  settledId = (await seed()).settledId;
});
afterAll(cleanup);

describe("readDriverSessions", () => {
  it("свои сеансы, новые первыми", async () => {
    const page = await readDriverSessions(mine, {});
    expect(page.rows.map((r) => r.sessionId)).toEqual(["S-LIVE", "S-FAILED", "S-OLD"]);
  });

  it("чужих сеансов в списке нет", async () => {
    const page = await readDriverSessions(mine, {});
    expect(page.rows.some((r) => r.sessionId === "S-THEIRS")).toBe(false);
  });

  it("фильтр по датам", async () => {
    const page = await readDriverSessions(mine, {
      from: new Date("2026-12-14T00:00:00.000Z"),
      to: new Date("2026-12-16T00:00:00.000Z"),
    });
    expect(page.rows.map((r) => r.sessionId)).toEqual(["S-FAILED"]);
  });

  it("курсор отдаёт следующую страницу без повторов", async () => {
    const first = await readDriverSessions(mine, { take: 2 });
    expect(first.rows.map((r) => r.sessionId)).toEqual(["S-LIVE", "S-FAILED"]);
    expect(first.nextCursor).not.toBeNull();
    const second = await readDriverSessions(mine, { take: 2, cursor: first.nextCursor });
    expect(second.rows.map((r) => r.sessionId)).toEqual(["S-OLD"]);
    expect(second.nextCursor).toBeNull();
  });

  it("строка истории называет станцию и оператора", async () => {
    const page = await readDriverSessions(mine, {});
    const row = page.rows.find((r) => r.sessionId === "S-OLD")!;
    expect(row.locationName).toBe("Centrum");
    expect(row.operatorName).toBe("Sieť");
    expect(row.timeZone).toBe("Europe/Bratislava");
  });

  it("у сеанса без станции в каталоге остаётся хотя бы EVSE ID", async () => {
    const page = await readDriverSessions(mine, {});
    const row = page.rows.find((r) => r.sessionId === "S-FAILED")!;
    expect(row.evseId).toBe("SK*ABC*E1001");
    expect(row.locationName).toBeNull();
  });
});

describe("readDriverSession", () => {
  it("свой сеанс читается", async () => {
    const row = await readDriverSession(mine, settledId);
    expect(row!.sessionId).toBe("S-OLD");
  });

  it("чужой сеанс — пусто, а не строка", async () => {
    expect(await readDriverSession(theirs, settledId)).toBeNull();
  });
});

describe("readActiveDriverSession", () => {
  it("живой сеанс водителя находится без идентификатора", async () => {
    const row = await readActiveDriverSession(mine);
    expect(row!.sessionId).toBe("S-LIVE");
  });

  it("у водителя без живого сеанса — пусто", async () => {
    await prisma.roamingSession.updateMany({
      where: { hubId: HUB, sessionId: "S-LIVE" },
      data: { status: "SETTLED" },
    });
    expect(await readActiveDriverSession(mine)).toBeNull();
  });
});

describe("readDriverReceipt", () => {
  it("сеанс с итогом отдаёт CDR и оператора", async () => {
    const receipt = await readDriverReceipt(mine, settledId);
    expect(receipt!.cdr.cdrId).toBe("CDR-OLD");
    expect(receipt!.operator.name).toBe("Sieť");
    expect(receipt!.timeZone).toBe("Europe/Bratislava");
  });

  it("сеанс без итога — чека ещё нет", async () => {
    const live = await prisma.roamingSession.findFirstOrThrow({
      where: { hubId: HUB, sessionId: "S-LIVE" },
    });
    expect(await readDriverReceipt(mine, live.id)).toBeNull();
  });

  it("чужой чек не отдаётся", async () => {
    expect(await readDriverReceipt(theirs, settledId)).toBeNull();
  });
});
