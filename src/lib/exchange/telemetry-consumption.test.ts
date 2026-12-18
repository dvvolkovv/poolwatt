import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";

import { ingestReadings } from "./telemetry-service";
import { getOrCreateWallet } from "./wallet-service";

// §30, US-27: у инвертора два канала — выработка и собственное потребление
// дома. Главное свойство второго: он **не выпускает токенов**. Съеденный
// киловатт-час продать нельзя, и если он попадёт в реестр, биржа будет
// торговать энергией, которой нет.

const PREFIX = "consumption-test-";
const ZONE = "CONSUMETEST";

let zoneId = "";
let assetId = "";
let userId = "";

const HOUR = new Date(Date.UTC(2026, 11, 18, 10, 0, 0));

async function cleanup() {
  await prisma.energyToken.deleteMany({ where: { zone: { code: ZONE } } });
  await prisma.meterReading.deleteMany({ where: { zone: { code: ZONE } } });
  await prisma.wallet.deleteMany({ where: { zone: { code: ZONE } } });
  await prisma.auditLog.deleteMany({ where: { entity: "MeterReading" } });
  await prisma.asset.deleteMany({ where: { gridZone: { code: ZONE } } });
  await prisma.company.deleteMany({ where: { legalName: { startsWith: PREFIX } } });
  await prisma.gridZone.deleteMany({ where: { code: ZONE } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

beforeAll(async () => {
  await cleanup();
  zoneId = (
    await prisma.gridZone.create({
      data: {
        code: ZONE,
        country: "SK",
        name: PREFIX + "zone",
        currency: "EUR",
        intervalMinutes: 60,
      },
    })
  ).id;
  userId = (await prisma.user.create({ data: { username: PREFIX + "owner", passwordHash: "x" } }))
    .id;
  const company = await prisma.company.create({
    data: {
      legalName: PREFIX + "company",
      country: "SK",
      regNumber: PREFIX + "1",
      type: "HOUSEHOLD",
      kybStatus: "APPROVED",
      ownerUserId: userId,
    },
  });
  assetId = (
    await prisma.asset.create({
      data: {
        companyId: company.id,
        kind: "SOLAR",
        name: PREFIX + "roof",
        capacityKw: 10,
        gridZoneId: zoneId,
        status: "ACTIVE",
      },
    })
  ).id;
  await getOrCreateWallet(userId, zoneId);
});

afterAll(async () => {
  await cleanup();
});

beforeEach(async () => {
  await prisma.energyToken.deleteMany({ where: { zoneId } });
  await prisma.meterReading.deleteMany({ where: { zoneId } });
});

describe("второй канал телеметрии: потребление", () => {
  it("показание потребления принимается и хранится", async () => {
    const outcome = await ingestReadings({
      assetId,
      readings: [{ intervalStart: HOUR.toISOString(), energyKwh: 3, kind: "consumption" }],
    });
    expect(outcome.accepted).toBe(1);

    const row = await prisma.meterReading.findFirstOrThrow({
      where: { assetId, kind: "CONSUMPTION" },
    });
    expect(Number(row.energyKwh)).toBe(3);
  });

  it("потребление не выпускает токенов — главное правило канала", async () => {
    await ingestReadings({
      assetId,
      readings: [{ intervalStart: HOUR.toISOString(), energyKwh: 3, kind: "consumption" }],
    });

    expect(await prisma.energyToken.count({ where: { assetId } })).toBe(0);
    const row = await prisma.meterReading.findFirstOrThrow({
      where: { assetId, kind: "CONSUMPTION" },
    });
    expect(row.mintedAt).toBeNull();
  });

  it("выработка того же интервала выпускает токен, и каналы не вытесняют друг друга", async () => {
    await ingestReadings({
      assetId,
      readings: [{ intervalStart: HOUR.toISOString(), energyKwh: 3, kind: "consumption" }],
    });
    const generation = await ingestReadings({
      assetId,
      readings: [{ intervalStart: HOUR.toISOString(), energyKwh: 8 }],
    });

    expect(generation.duplicates).toBe(0);
    expect(generation.mintedKwh).toBe(8);
    expect(await prisma.meterReading.count({ where: { assetId, intervalStart: HOUR } })).toBe(2);
    expect(await prisma.energyToken.count({ where: { assetId } })).toBe(1);
  });

  it("повтор того же канала за тот же интервал остаётся повтором", async () => {
    await ingestReadings({
      assetId,
      readings: [{ intervalStart: HOUR.toISOString(), energyKwh: 3, kind: "consumption" }],
    });
    const again = await ingestReadings({
      assetId,
      readings: [{ intervalStart: HOUR.toISOString(), energyKwh: 4, kind: "consumption" }],
    });
    expect(again.duplicates).toBe(1);
    expect(await prisma.meterReading.count({ where: { assetId, kind: "CONSUMPTION" } })).toBe(1);
  });

  it("без указания канала показание остаётся выработкой", async () => {
    await ingestReadings({
      assetId,
      readings: [{ intervalStart: HOUR.toISOString(), energyKwh: 5 }],
    });
    const row = await prisma.meterReading.findFirstOrThrow({ where: { assetId } });
    expect(row.kind).toBe("GENERATION");
  });
});
