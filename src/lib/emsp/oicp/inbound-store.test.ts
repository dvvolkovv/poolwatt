// Приём уведомлений и итоговых записей — с базой. На боевом боксе не
// прогоняется: `poolwatt_test` там в одном Postgres с боевой базой.

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/lib/prisma";

import { type CatalogueLocation, upsertLocation, upsertTariff } from "../catalogue";
import { PRIMARY_HUB_ID } from "../hubs";
import { openSession } from "../session-store";
import { receiveChargeDetailRecord, receiveChargingNotification } from "./inbound";

const HUB = PRIMARY_HUB_ID;
const PREFIX = "test_inbound_";
const EVSE_ID = "SK*TIN*E1001";
const SESSION_ID = `${PREFIX}session-1`;

const OPEN = {
  HUB_ROAMING: "open",
  EMSP_PROVIDER_ID: "SK-PWT",
  HUB_OICP_URL: "https://service.hubject.com",
  HUB_OICP_TOKEN: "secret-token",
  HUB_INBOUND_KEY: "k".repeat(32),
};

const PARTY = {
  hubId: HUB,
  countryCode: "SK",
  partyId: "TIN",
  role: "CPO",
  name: "Testovacia sieť",
};

const LOCATION: CatalogueLocation = {
  locationId: `${PREFIX}LOC-1`,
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
      evseId: EVSE_ID,
      status: "AVAILABLE",
      maxPowerKw: 150,
      connectors: [
        {
          connectorId: "1",
          standard: "IEC_62196_T2_COMBO",
          format: "CABLE",
          powerType: "DC",
          maxPowerKw: 150,
          tariffIds: [`${PREFIX}TAR-DC`],
        },
      ],
    },
  ],
};

const TARIFF = {
  hubId: HUB,
  tariffId: `${PREFIX}TAR-DC`,
  currency: "EUR",
  timeZone: "Europe/Bratislava",
  elements: [
    {
      priceComponents: [{ type: "ENERGY", price: 0.5, vat: 20, stepSize: 1 }],
    },
  ],
};

let userId = "";

async function cleanup() {
  await prisma.roamingCdr.deleteMany({ where: { hubId: HUB, sessionId: { startsWith: PREFIX } } });
  await prisma.roamingSession.deleteMany({
    where: { hubId: HUB, sessionId: { startsWith: PREFIX } },
  });
  await prisma.hubMessage.deleteMany({ where: { correlationId: { startsWith: PREFIX } } });
  await prisma.roamingConnector.deleteMany({ where: { evse: { evseId: EVSE_ID } } });
  await prisma.roamingEvse.deleteMany({ where: { evseId: EVSE_ID } });
  await prisma.roamingLocation.deleteMany({ where: { locationId: LOCATION.locationId } });
  await prisma.roamingTariff.deleteMany({ where: { hubId: HUB, tariffId: TARIFF.tariffId } });
  await prisma.roamingParty.deleteMany({ where: { hubId: HUB, partyId: "TIN" } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

async function session(
  status?: "CHARGING" | "COMPLETED" | "FAILED",
  quote?: unknown,
  holdAmount = 30,
) {
  const { session: row } = await openSession(
    { hubId: HUB, sessionId: SESSION_ID, userId, evseId: EVSE_ID, holdAmount, quote },
    OPEN,
  );
  if (status) {
    await prisma.roamingSession.update({ where: { id: row.id }, data: { status } });
  }
  return row;
}

function stored() {
  return prisma.roamingSession.findUniqueOrThrow({
    where: { hubId_sessionId: { hubId: HUB, sessionId: SESSION_ID } },
  });
}

beforeEach(async () => {
  await cleanup();
  userId = (await prisma.user.create({ data: { username: `${PREFIX}driver` } })).id;
  await upsertLocation({ hubId: HUB, party: PARTY, location: LOCATION }, OPEN);
  await upsertTariff(TARIFF, PARTY, OPEN);
});

afterAll(cleanup);

describe("приём уведомлений станции", () => {
  it("«начал» двигает сеанс в зарядку", async () => {
    await session();
    const result = await receiveChargingNotification(
      { Type: "Start", SessionID: SESSION_ID, EvseID: EVSE_ID },
      OPEN,
    );

    expect(result.body).toMatchObject({ Result: true, SessionID: SESSION_ID });
    const row = await stored();
    expect(row.status).toBe("CHARGING");
    expect(row.lastSeenAt).not.toBeNull();
  });

  it("ход зарядки двигает кВт·ч", async () => {
    await session("CHARGING");
    await receiveChargingNotification(
      {
        Type: "Progress",
        SessionID: SESSION_ID,
        EvseID: EVSE_ID,
        ConsumedEnergyProgress: 11.2,
        ChargingDuration: 1_800_000,
      },
      OPEN,
    );

    const row = await stored();
    expect(Number(row.energyKwh)).toBe(11.2);
    expect(row.status).toBe("CHARGING");
  });

  it("ход зарядки пишет деньги водителя, а не цену оператора", async () => {
    // Тариф 0,50 за кВт·ч, ставка 18 %: 11,2 кВт·ч — это 5,60 оператору и
    // 1,01 наценки, итого 6,61. Прежде приёмник не писал стоимость вовсе, и
    // экран хода зарядки показывал прочерк всю зарядку.
    await session("CHARGING", { markup: { percent: 18 } });
    await receiveChargingNotification(
      {
        Type: "Progress",
        SessionID: SESSION_ID,
        EvseID: EVSE_ID,
        ConsumedEnergyProgress: 11.2,
        ChargingDuration: 1_800_000,
      },
      OPEN,
    );

    expect(Number((await stored()).driverCost)).toBe(6.61);
  });

  it("ставки в снимке нет — деньги не выдумываются, причина в журнале", async () => {
    await session("CHARGING", { total: 19.2 });
    const result = await receiveChargingNotification(
      { Type: "Progress", SessionID: SESSION_ID, EvseID: EVSE_ID, ConsumedEnergyProgress: 11.2 },
      OPEN,
    );

    expect(result.body).toMatchObject({ Result: true });
    expect((await stored()).driverCost).toBeNull();
    expect(result.journal.error).toMatch(/ставк/i);
  });

  it("тариф неизвестен — уведомление принято, число прежнее, причина в журнале", async () => {
    // Зарядка идёт физически. Отказать по такому уведомлению значит заставить
    // хаб повторять его вечно и потерять кВт·ч.
    await session("CHARGING", { markup: { percent: 18 } });
    await receiveChargingNotification(
      { Type: "Progress", SessionID: SESSION_ID, EvseID: EVSE_ID, ConsumedEnergyProgress: 11.2 },
      OPEN,
    );
    await prisma.roamingTariff.deleteMany({ where: { hubId: HUB, tariffId: TARIFF.tariffId } });

    const result = await receiveChargingNotification(
      { Type: "Progress", SessionID: SESSION_ID, EvseID: EVSE_ID, ConsumedEnergyProgress: 20 },
      OPEN,
    );

    expect(result.body).toMatchObject({ Result: true });
    const row = await stored();
    expect(Number(row.energyKwh)).toBe(20);
    expect(Number(row.driverCost)).toBe(6.61);
    expect(result.journal.error).toMatch(/тариф/i);
  });

  it("80 % удержания — одно письмо и одна строка журнала, второе уведомление — ни одного", async () => {
    // Холд 10, тариф 0,50, ставка 18 %: 14 кВт·ч — это 8,26, то есть 82,6 %.
    await prisma.user.update({
      where: { id: userId },
      data: { email: `${PREFIX}driver@test.local`, emailVerified: new Date() },
    });
    await session("CHARGING", { markup: { percent: 18 } }, 10);
    const send = vi.fn();

    const first = await receiveChargingNotification(
      { Type: "Progress", SessionID: SESSION_ID, EvseID: EVSE_ID, ConsumedEnergyProgress: 14 },
      OPEN,
      prisma,
      { send },
    );

    expect(first.body).toMatchObject({ Result: true });
    expect(send).toHaveBeenCalledTimes(1);
    const row = await stored();
    expect(row.holdWarnedAt).not.toBeNull();
    expect(row.status).toBe("CHARGING");

    const audit = await prisma.auditLog.findMany({
      where: { entity: "RoamingSession", entityId: row.id, action: "roaming.hold.warned" },
    });
    expect(audit).toHaveLength(1);

    // 88,5 % — порог тот же самый, и говорить о нём второй раз незачем.
    await receiveChargingNotification(
      { Type: "Progress", SessionID: SESSION_ID, EvseID: EVSE_ID, ConsumedEnergyProgress: 15 },
      OPEN,
      prisma,
      { send },
    );
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("100 % удержания — сеанс уходит в останов с названной причиной", async () => {
    // 20 кВт·ч — это 11,80 при холде 10: дальше заряжать нельзя.
    await session("CHARGING", { markup: { percent: 18 } }, 10);

    const result = await receiveChargingNotification(
      { Type: "Progress", SessionID: SESSION_ID, EvseID: EVSE_ID, ConsumedEnergyProgress: 20 },
      OPEN,
      prisma,
      { send: vi.fn() },
    );

    expect(result.body).toMatchObject({ Result: true });
    const row = await stored();
    expect(row.status).toBe("STOPPING");
    expect(row.closeReason).toMatch(/удержание исчерпано/i);
    // Команду хабу шлёт прогон сроков: внутри ответа хабу чужой узел может
    // молчать тридцать секунд.
    expect(row.stopCommandAt).toBeNull();
  });

  it("объём назад не едет: уведомления приходят не по порядку", async () => {
    await session("CHARGING");
    await receiveChargingNotification(
      { Type: "Progress", SessionID: SESSION_ID, EvseID: EVSE_ID, ConsumedEnergyProgress: 11.2 },
      OPEN,
    );
    const result = await receiveChargingNotification(
      { Type: "Progress", SessionID: SESSION_ID, EvseID: EVSE_ID, ConsumedEnergyProgress: 4 },
      OPEN,
    );

    expect(result.body).toMatchObject({ Result: true });
    expect(Number((await stored()).energyKwh)).toBe(11.2);
  });

  it("поздний ход зарядки принимается и ничего не двигает", async () => {
    await session("COMPLETED");
    await prisma.roamingSession.update({
      where: { hubId_sessionId: { hubId: HUB, sessionId: SESSION_ID } },
      data: { energyKwh: 20 },
    });

    const result = await receiveChargingNotification(
      { Type: "Progress", SessionID: SESSION_ID, EvseID: EVSE_ID, ConsumedEnergyProgress: 99 },
      OPEN,
    );

    expect(result.body).toMatchObject({ Result: true });
    expect(result.journal.ok).toBe(true);
    const row = await stored();
    expect(Number(row.energyKwh)).toBe(20);
    expect(row.status).toBe("COMPLETED");
  });

  it("сеанса нет — отказ с Result: false, а не 404 хабу", async () => {
    const result = await receiveChargingNotification(
      { Type: "Progress", SessionID: `${PREFIX}no-such`, EvseID: EVSE_ID },
      OPEN,
    );
    expect(result.body).toMatchObject({ Result: false, StatusCode: { Code: "022" } });
    expect(result.journal.ok).toBe(false);
  });

  it("«начал» по сеансу, закрытому отказом, сеанс не двигает", async () => {
    await session("FAILED");
    const result = await receiveChargingNotification(
      { Type: "Start", SessionID: SESSION_ID, EvseID: EVSE_ID },
      OPEN,
    );

    expect(result.body).toMatchObject({ Result: false });
    expect((await stored()).status).toBe("FAILED");
  });

  it("неразбираемое уведомление — отказ, сеанс не тронут", async () => {
    await session("CHARGING");
    const result = await receiveChargingNotification(
      { Type: "Teleport", SessionID: SESSION_ID, EvseID: EVSE_ID },
      OPEN,
    );
    expect(result.body).toMatchObject({ Result: false, StatusCode: { Code: "022" } });
    expect((await stored()).status).toBe("CHARGING");
  });
});

describe("приём итоговой записи", () => {
  const CDR = {
    SessionID: SESSION_ID,
    EvseID: EVSE_ID,
    PartnerProductID: "DC",
    SessionStart: "2026-12-19T10:00:00Z",
    ChargingStart: "2026-12-19T10:02:00Z",
    ChargingEnd: "2026-12-19T11:02:00Z",
    SessionEnd: "2026-12-19T11:20:00Z",
    MeterValueStart: 1000,
    MeterValueEnd: 1020,
    ConsumedEnergy: 20,
  };

  it("итог ложится в базу, сеанс доводится до расчёта", async () => {
    await session("CHARGING");
    const result = await receiveChargeDetailRecord(CDR, OPEN);

    expect(result.body).toMatchObject({ Result: true, SessionID: SESSION_ID });
    const cdr = await prisma.roamingCdr.findUniqueOrThrow({
      where: { hubId_cdrId: { hubId: HUB, cdrId: SESSION_ID } },
    });
    expect(Number(cdr.totalEnergyKwh)).toBe(20);
    // 20 кВт·ч по 0,5 — десять евро, и это цена CPO, а не наша.
    expect(Number(cdr.cpoTotal)).toBe(10);
    expect((await stored()).status).toBe("SETTLED");
  });

  it("повторная доставка итога второй записи не делает", async () => {
    await session("CHARGING");
    await receiveChargeDetailRecord(CDR, OPEN);
    const again = await receiveChargeDetailRecord(CDR, OPEN);

    expect(again.body).toMatchObject({ Result: true });
    expect(again.journal.error).toMatch(/повторная доставка/);
    expect(
      await prisma.roamingCdr.count({ where: { hubId: HUB, cdrId: SESSION_ID } }),
    ).toBe(1);
  });

  it("итог больше холда уводит сеанс в доплату, а не в расчёт", async () => {
    await session("CHARGING");
    await prisma.roamingSession.update({
      where: { hubId_sessionId: { hubId: HUB, sessionId: SESSION_ID } },
      data: { holdAmount: 5 },
    });

    await receiveChargeDetailRecord(CDR, OPEN);
    expect((await stored()).status).toBe("PAYMENT_DUE");
  });

  it("тарифа у точки нет — отказ с повтором, а не списание по выдуманной сумме", async () => {
    await session("CHARGING");
    await prisma.roamingTariff.deleteMany({ where: { hubId: HUB, tariffId: TARIFF.tariffId } });

    const result = await receiveChargeDetailRecord(CDR, OPEN);

    expect(result.body).toMatchObject({ Result: false, StatusCode: { Code: "022" } });
    expect(await prisma.roamingCdr.count({ where: { hubId: HUB, cdrId: SESSION_ID } })).toBe(0);
    expect((await stored()).status).toBe("CHARGING");
  });

  it("итог без SessionID не принимается вовсе", async () => {
    const result = await receiveChargeDetailRecord({ ...CDR, SessionID: "" }, OPEN);
    expect(result.body).toMatchObject({ Result: false });
  });

  it("итог по сеансу, которого у нас нет, всё равно сохраняется", async () => {
    // Потерянный итог — хуже, чем итог без сеанса: чужие идентификаторы
    // хранятся строкой, а не только ссылкой.
    const result = await receiveChargeDetailRecord(CDR, OPEN);
    expect(result.body).toMatchObject({ Result: true });
    const cdr = await prisma.roamingCdr.findUniqueOrThrow({
      where: { hubId_cdrId: { hubId: HUB, cdrId: SESSION_ID } },
    });
    expect(cdr.sessionRowId).toBeNull();
  });
});
