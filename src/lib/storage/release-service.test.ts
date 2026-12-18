import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { num } from "@/lib/exchange/decimal";
import { routeTokens } from "@/lib/exchange/token-registry";
import { mintToken } from "@/lib/exchange/token-registry";
import { getOrCreateWallet } from "@/lib/exchange/wallet-service";
import { prisma } from "@/lib/prisma";

import {
  bankCheapGeneration,
  bankFor,
  dispatchStorage,
  releasableKwh,
  releaseFromStorage,
  roomUnderCeilingKwh,
  storageKey,
} from "./release-service";

const PREFIX = "storage-test-";
const ZONE = "STORTEST";

let zoneId = "";
let userId = "";
let assetId = "";
let walletId = "";

async function cleanup() {
  await prisma.order.deleteMany({ where: { zone: { code: ZONE } } });
  await prisma.energyToken.deleteMany({ where: { zone: { code: ZONE } } });
  await prisma.wallet.deleteMany({ where: { zone: { code: ZONE } } });
  await prisma.auditLog.deleteMany({ where: { actor: "system", entity: "Asset" } });
  await prisma.asset.deleteMany({ where: { gridZone: { code: ZONE } } });
  await prisma.company.deleteMany({ where: { legalName: { startsWith: PREFIX } } });
  await prisma.gridZone.deleteMany({ where: { code: ZONE } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

/** Хранилище на 20 кВт·ч с запасом 12 и резервом 20%. */
async function fillStorage(storedKwh: number) {
  await prisma.energyToken.deleteMany({ where: { zoneId } });
  await prisma.order.deleteMany({ where: { zoneId } });
  await prisma.asset.update({ where: { id: assetId }, data: { storedKwh: 0 } });
  await prisma.wallet.update({ where: { id: walletId }, data: { kwhBalance: 0 } });

  const token = await mintToken(prisma, {
    assetId,
    zoneId,
    intervalStart: new Date(Date.UTC(2026, 11, 18, 2, 0, 0)),
    amountKwh: storedKwh,
    ownerWalletId: walletId,
  });
  await prisma.$transaction((tx) =>
    routeTokens(tx, { tokenId: token.id, amountKwh: storedKwh, target: { kind: "storage", assetId } }),
  );
}

beforeAll(async () => {
  await cleanup();
  const zone = await prisma.gridZone.create({
    data: {
      code: ZONE,
      country: "SK",
      name: PREFIX + "zone",
      currency: "EUR",
      intervalMinutes: 60,
      spotPrice: 0.25,
      corridorPct: 90,
    },
  });
  zoneId = zone.id;
  userId = (
    await prisma.user.create({ data: { username: PREFIX + "owner", passwordHash: "x" } })
  ).id;
  const company = await prisma.company.create({
    data: {
      legalName: PREFIX + "company",
      country: "SK",
      regNumber: PREFIX + "1",
      type: "PRODUCER",
      kybStatus: "APPROVED",
      ownerUserId: userId,
    },
  });
  const asset = await prisma.asset.create({
    data: {
      companyId: company.id,
      kind: "STORAGE",
      name: PREFIX + "bank",
      capacityKw: 5,
      storageKwh: 20,
      storedKwh: 0,
      reserveSocPct: 20,
      gridZoneId: zoneId,
      status: "ACTIVE",
      storagePlanOn: true,
      dischargeAbovePrice: 0.2,
      chargeBelowPrice: 0.1,
    },
  });
  assetId = asset.id;
  walletId = (await getOrCreateWallet(userId, zoneId)).id;
});

afterAll(cleanup);

beforeEach(async () => {
  await fillStorage(12);
});

describe("releasableKwh", () => {
  it("резерв не отдаётся", () => {
    expect(
      releasableKwh({ kind: "STORAGE", storageKwh: 20, storedKwh: 12, reserveSocPct: 20 }),
    ).toBeCloseTo(8, 3);
  });

  it("у объекта без хранилища отдавать нечего", () => {
    expect(
      releasableKwh({ kind: "SOLAR", storageKwh: null, storedKwh: 0, reserveSocPct: 0 }),
    ).toBe(0);
  });
});

describe("releaseFromStorage", () => {
  it("возвращает запас в оборот и уменьшает счётчик заряда", async () => {
    const released = await prisma.$transaction((tx) =>
      releaseFromStorage(tx, { assetId, amountKwh: 5 }),
    );
    expect(released).toBeCloseTo(5, 3);

    const asset = await prisma.asset.findUniqueOrThrow({ where: { id: assetId } });
    expect(num(asset.storedKwh)).toBeCloseTo(7, 3);

    const available = await prisma.energyToken.findMany({
      where: { assetId, status: "AVAILABLE" },
      select: { amountKwh: true, storedInAssetId: true },
    });
    expect(available).toHaveLength(1);
    expect(num(available[0].amountKwh)).toBeCloseTo(5, 3);
    expect(available[0].storedInAssetId).toBeNull();
  });

  it("больше, чем лежит, не отдаётся", async () => {
    const released = await prisma.$transaction((tx) =>
      releaseFromStorage(tx, { assetId, amountKwh: 100 }),
    );
    expect(released).toBeCloseTo(12, 3);
    const asset = await prisma.asset.findUniqueOrThrow({ where: { id: assetId } });
    expect(num(asset.storedKwh)).toBeCloseTo(0, 3);
  });

  it("пыль не трогает ни партии, ни журнал", async () => {
    const released = await prisma.$transaction((tx) =>
      releaseFromStorage(tx, { assetId, amountKwh: 0 }),
    );
    expect(released).toBe(0);
    const stored = await prisma.energyToken.count({ where: { assetId, status: "STORED" } });
    expect(stored).toBe(1);
  });
});

describe("dispatchStorage", () => {
  const interval = new Date(Date.UTC(2026, 11, 18, 11, 0, 0));

  it("дорогой час: отдаёт по мощности объекта и ставит заявку", async () => {
    const result = await dispatchStorage(zoneId, interval);

    // Мощность 5 кВт на часовом интервале — пять киловатт-часов за проход.
    expect(result.releasedKwh).toBeCloseTo(5, 3);
    expect(result.releases[0].orderId).not.toBeNull();
    expect(result.releases[0].price).toBeCloseTo(0.25, 4);

    const order = await prisma.order.findUniqueOrThrow({
      where: { id: result.releases[0].orderId! },
    });
    expect(order.side).toBe("SELL");
    expect(num(order.amountKwh)).toBeCloseTo(5, 3);
    expect(order.idempotencyKey).toBe(storageKey(assetId, interval));
  });

  it("повторный проход того же интервала не создаёт вторую заявку", async () => {
    const first = await dispatchStorage(zoneId, interval);
    const second = await dispatchStorage(zoneId, interval);

    expect(second.releases[0]?.replay).toBe(true);
    const orders = await prisma.order.count({
      where: { zoneId, idempotencyKey: storageKey(assetId, interval) },
    });
    expect(orders).toBe(1);
    expect(first.releases[0].orderId).toBe(second.releases[0].orderId);
  });

  it("дешёвый час: не отдаёт ничего", async () => {
    await prisma.gridZone.update({ where: { id: zoneId }, data: { spotPrice: 0.05 } });
    try {
      const result = await dispatchStorage(zoneId, interval);
      expect(result.releasedKwh).toBe(0);
      expect(result.releases).toEqual([]);
      const asset = await prisma.asset.findUniqueOrThrow({ where: { id: assetId } });
      expect(num(asset.storedKwh)).toBeCloseTo(12, 3);
    } finally {
      await prisma.gridZone.update({ where: { id: zoneId }, data: { spotPrice: 0.25 } });
    }
  });

  it("выключенное правило не трогает запас", async () => {
    await prisma.asset.update({ where: { id: assetId }, data: { storagePlanOn: false } });
    try {
      const result = await dispatchStorage(zoneId, interval);
      expect(result.releases).toEqual([]);
    } finally {
      await prisma.asset.update({ where: { id: assetId }, data: { storagePlanOn: true } });
    }
  });

  it("запас на резерве: отдавать нечего", async () => {
    await fillStorage(4); // резерв 20% от 20 — ровно 4 кВт·ч
    const result = await dispatchStorage(zoneId, interval);
    expect(result.releasedKwh).toBe(0);
  });
});

describe("дешёвый час: выработка уходит в батарею, а не на рынок", () => {
  it("батарея дома принимает выработку панелей того же участника", async () => {
    const company = await prisma.company.findFirstOrThrow({
      where: { legalName: { startsWith: PREFIX } },
      select: { id: true },
    });
    const panels = await prisma.asset.create({
      data: {
        companyId: company.id,
        kind: "SOLAR",
        name: PREFIX + "panels",
        capacityKw: 8,
        gridZoneId: zoneId,
        status: "ACTIVE",
      },
    });
    try {
      const bank = await bankFor({
        id: panels.id,
        companyId: company.id,
        gridZoneId: zoneId,
        kind: "SOLAR",
      });
      expect(bank?.id).toBe(assetId);
      expect(roomUnderCeilingKwh(bank!)).toBeCloseTo(8, 3);

      const interval = new Date(Date.UTC(2026, 11, 18, 3, 0, 0));
      await mintToken(prisma, {
        assetId: panels.id,
        zoneId,
        intervalStart: interval,
        amountKwh: 3,
        ownerWalletId: walletId,
      });

      const banked = await bankCheapGeneration({
        assetId: panels.id,
        bankAssetId: assetId,
        intervalStart: interval,
        amountKwh: 3,
      });

      expect(banked).toBeCloseTo(3, 3);
      const asset = await prisma.asset.findUniqueOrThrow({ where: { id: assetId } });
      expect(num(asset.storedKwh)).toBeCloseTo(15, 3);
    } finally {
      await prisma.energyToken.deleteMany({ where: { assetId: panels.id } });
      await prisma.asset.delete({ where: { id: panels.id } });
    }
  });

  it("батареи с выключенным правилом нет вовсе", async () => {
    await prisma.asset.update({ where: { id: assetId }, data: { storagePlanOn: false } });
    try {
      const bank = await bankFor({
        id: assetId,
        companyId: (
          await prisma.asset.findUniqueOrThrow({
            where: { id: assetId },
            select: { companyId: true },
          })
        ).companyId,
        gridZoneId: zoneId,
        kind: "STORAGE",
      });
      expect(bank).toBeNull();
    } finally {
      await prisma.asset.update({ where: { id: assetId }, data: { storagePlanOn: true } });
    }
  });

  it("выше потолка заряда не запасает", async () => {
    await prisma.asset.update({ where: { id: assetId }, data: { maxSocPct: 60 } });
    try {
      const bank = await bankFor({
        id: assetId,
        companyId: "неважно",
        gridZoneId: zoneId,
        kind: "STORAGE",
      });
      // Потолок 60% от 20 кВт·ч — в хранилище уже 12, свободного места нет.
      expect(roomUnderCeilingKwh(bank!)).toBe(0);
    } finally {
      await prisma.asset.update({ where: { id: assetId }, data: { maxSocPct: 100 } });
    }
  });
});
