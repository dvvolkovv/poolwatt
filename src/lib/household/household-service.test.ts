import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";

import {
  HouseholdError,
  addHouseholdAsset,
  readHousehold,
  registerHousehold,
} from "./household-service";

const PREFIX = "hh-test-";
const ZONE = "HHTEST";

let userId = "";
let otherUserId = "";
let zoneId = "";

async function cleanup() {
  await prisma.meterReading.deleteMany({ where: { zone: { code: ZONE } } });
  await prisma.asset.deleteMany({ where: { gridZone: { code: ZONE } } });
  await prisma.listingApplication.deleteMany({
    where: { company: { legalName: { startsWith: PREFIX } } },
  });
  await prisma.auditLog.deleteMany({ where: { actor: { startsWith: PREFIX } } });
  await prisma.company.deleteMany({ where: { legalName: { startsWith: PREFIX } } });
  await prisma.gridZone.deleteMany({ where: { code: ZONE } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

beforeAll(async () => {
  await cleanup();
  const zone = await prisma.gridZone.create({
    data: { code: ZONE, country: "SK", name: PREFIX + "zone", currency: "EUR" },
  });
  zoneId = zone.id;
  userId = (
    await prisma.user.create({ data: { username: PREFIX + "owner", passwordHash: "x" } })
  ).id;
  otherUserId = (
    await prisma.user.create({ data: { username: PREFIX + "other", passwordHash: "x" } })
  ).id;
});

afterAll(cleanup);

describe("регистрация дома", () => {
  it("заводит участника и черновик заявки на листинг", async () => {
    const { companyId } = await registerHousehold({
      userId,
      label: PREFIX + "дом у леса",
      country: "sk",
      address: "Братислава, Прегонная 5",
      latitude: 48.15,
      longitude: 17.11,
      gridZoneId: zoneId,
    });

    const company = await prisma.company.findUniqueOrThrow({
      where: { id: companyId },
      include: { applications: true },
    });
    expect(company.type).toBe("HOUSEHOLD");
    expect(company.country).toBe("SK");
    // Дом — не юрлицо, и проверка за него не выдаётся: путь листинга общий.
    expect(company.kybStatus).toBe("PENDING");
    expect(company.applications).toHaveLength(1);
    expect(company.applications[0].status).toBe("DRAFT");
  });

  it("второй дом тому же человеку не заводится", async () => {
    await expect(
      registerHousehold({
        userId,
        label: PREFIX + "второй дом",
        country: "SK",
        address: "ещё один адрес",
        latitude: null,
        longitude: null,
        gridZoneId: zoneId,
      }),
    ).rejects.toBeInstanceOf(HouseholdError);
  });

  it("у человека без дома кабинета нет — это пустота, а не ошибка", async () => {
    expect(await readHousehold(otherUserId)).toBeNull();
  });
});

describe("объекты дома", () => {
  it("панели и хранилище заводятся домом, а объект чужого дома — нет", async () => {
    const house = await readHousehold(userId);
    expect(house).not.toBeNull();

    await addHouseholdAsset(userId, {
      kind: "SOLAR",
      name: PREFIX + "панели на крыше",
      capacityKw: 8.4,
      storageKwh: null,
    });
    await addHouseholdAsset(userId, {
      kind: "STORAGE",
      name: PREFIX + "домашний power bank",
      capacityKw: 5,
      storageKwh: 10,
    });

    await expect(
      addHouseholdAsset(otherUserId, {
        kind: "SOLAR",
        name: PREFIX + "чужие панели",
        capacityKw: 3,
        storageKwh: null,
      }),
    ).rejects.toBeInstanceOf(HouseholdError);

    const after = await readHousehold(userId);
    expect(after?.assets.map((a) => a.kind).sort()).toEqual(["SOLAR", "STORAGE"]);
    // Проверки нет — объект стоит в черновике и ничего не выпускает.
    expect(after?.assets.every((a) => a.status === "DRAFT")).toBe(true);
  });

  it("хранилище без ёмкости не заводится", async () => {
    await expect(
      addHouseholdAsset(userId, {
        kind: "STORAGE",
        name: PREFIX + "без ёмкости",
        capacityKw: 5,
        storageKwh: null,
      }),
    ).rejects.toThrow();
  });

  it("адрес и зона дома достаются объекту сами", async () => {
    const house = await readHousehold(userId);
    const asset = await prisma.asset.findFirstOrThrow({
      where: { name: PREFIX + "панели на крыше" },
      select: { address: true, gridZoneId: true, latitude: true },
    });
    expect(asset.address).toBe(house?.address);
    expect(asset.gridZoneId).toBe(zoneId);
    expect(asset.latitude).toBe(48.15);
  });
});

describe("сводка дома", () => {
  it("считает выработку, запас и доли распределения", async () => {
    const asset = await prisma.asset.findFirstOrThrow({
      where: { name: PREFIX + "панели на крыше" },
      select: { id: true },
    });
    const now = new Date();
    await prisma.meterReading.createMany({
      data: [0, 1, 2].map((hours) => ({
        assetId: asset.id,
        zoneId,
        intervalStart: new Date(now.getTime() - (hours + 1) * 3_600_000),
        intervalEnd: new Date(now.getTime() - hours * 3_600_000),
        energyKwh: 2,
        validationStatus: "VALID" as const,
        source: "rest",
      })),
    });
    await prisma.asset.updateMany({
      where: { name: PREFIX + "домашний power bank" },
      data: { storedKwh: 4.5 },
    });

    const house = await readHousehold(userId);

    expect(house?.totals.todayKwh).toBeCloseTo(6, 3);
    expect(house?.totals.storedKwh).toBeCloseTo(4.5, 3);
    // Доли по умолчанию: всё на рынок, пока дом не сказал иначе.
    expect(house?.totals.toSelfPct).toBe(0);
    expect(house?.totals.toMarketPct).toBe(100);
    expect(house?.hasStorage).toBe(true);
  });
});
