import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";

import {
  InsufficientTokensError,
  burnTokens,
  mintToken,
  routeTokens,
  transferTokens,
} from "./token-registry";
import { holdKwh } from "./wallet-holds";

const PREFIX = "token-holds-";
const ZONE = "TOKENHOLDS";

let zoneId = "";
let assetId = "";
let walletId = "";
let otherWalletId = "";

async function cleanup() {
  await prisma.energyToken.deleteMany({ where: { zone: { code: ZONE } } });
  await prisma.wallet.deleteMany({ where: { zone: { code: ZONE } } });
  await prisma.asset.deleteMany({ where: { gridZone: { code: ZONE } } });
  await prisma.company.deleteMany({ where: { legalName: { startsWith: PREFIX } } });
  await prisma.gridZone.deleteMany({ where: { code: ZONE } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

/** Ровно `amountKwh` на кошельке и ни одного удержания. */
async function reset(amountKwh: number) {
  await prisma.energyToken.deleteMany({ where: { zoneId } });
  await prisma.wallet.updateMany({
    where: { zoneId },
    data: { kwhBalance: 0, heldKwh: 0 },
  });
  await mintToken(prisma, {
    assetId,
    zoneId,
    intervalStart: new Date(Date.UTC(2026, 11, 18, 3, 0, 0)),
    amountKwh,
    ownerWalletId: walletId,
  });
}

beforeAll(async () => {
  await cleanup();
  zoneId = (
    await prisma.gridZone.create({
      data: { code: ZONE, country: "SK", name: PREFIX + "zone", currency: "EUR" },
    })
  ).id;
  const owner = await prisma.user.create({
    data: { username: PREFIX + "owner", passwordHash: "x" },
  });
  const other = await prisma.user.create({
    data: { username: PREFIX + "other", passwordHash: "x" },
  });
  const company = await prisma.company.create({
    data: {
      legalName: PREFIX + "company",
      country: "SK",
      regNumber: PREFIX + "1",
      type: "PRODUCER",
      kybStatus: "APPROVED",
      ownerUserId: owner.id,
    },
  });
  assetId = (
    await prisma.asset.create({
      data: {
        companyId: company.id,
        gridZoneId: zoneId,
        kind: "SOLAR",
        name: PREFIX + "asset",
        capacityKw: 10,
        status: "ACTIVE",
      },
    })
  ).id;
  walletId = (
    await prisma.wallet.create({ data: { ownerUserId: owner.id, zoneId, currency: "EUR" } })
  ).id;
  otherWalletId = (
    await prisma.wallet.create({ data: { ownerUserId: other.id, zoneId, currency: "EUR" } })
  ).id;
});

afterAll(cleanup);

beforeEach(async () => {
  await reset(100);
});

describe("§17: удержанные кВт·ч не тратит никто", () => {
  it("сжечь удержанное нельзя, свободное — можно", async () => {
    expect(await holdKwh(prisma, walletId, 70)).toBe(true);

    await expect(
      prisma.$transaction((tx) => burnTokens(tx, { walletId, amountKwh: 40 })),
    ).rejects.toBeInstanceOf(InsufficientTokensError);

    await prisma.$transaction((tx) => burnTokens(tx, { walletId, amountKwh: 30 }));
    const wallet = await prisma.wallet.findUniqueOrThrow({ where: { id: walletId } });
    expect(Number(wallet.kwhBalance)).toBe(70);
    expect(Number(wallet.heldKwh)).toBe(70);
  });

  it("перевести удержанное нельзя", async () => {
    await holdKwh(prisma, walletId, 95);
    await expect(
      prisma.$transaction((tx) =>
        transferTokens(tx, { fromWalletId: walletId, toWalletId: otherWalletId, amountKwh: 10 }),
      ),
    ).rejects.toBeInstanceOf(InsufficientTokensError);
  });

  it("перевести свободное можно", async () => {
    await holdKwh(prisma, walletId, 60);
    await prisma.$transaction((tx) =>
      transferTokens(tx, { fromWalletId: walletId, toWalletId: otherWalletId, amountKwh: 40 }),
    );
    const other = await prisma.wallet.findUniqueOrThrow({ where: { id: otherWalletId } });
    expect(Number(other.kwhBalance)).toBe(40);
  });

  it("две одновременные траты одних и тех же кВт·ч: проходит одна", async () => {
    const results = await Promise.allSettled([
      prisma.$transaction((tx) => burnTokens(tx, { walletId, amountKwh: 60 })),
      prisma.$transaction((tx) => burnTokens(tx, { walletId, amountKwh: 60 })),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const wallet = await prisma.wallet.findUniqueOrThrow({ where: { id: walletId } });
    expect(Number(wallet.kwhBalance)).toBe(40);
  });

  it("уход к агрегатору тоже уважает удержание", async () => {
    await holdKwh(prisma, walletId, 95);
    const token = await prisma.energyToken.findFirstOrThrow({ where: { ownerWalletId: walletId } });
    await expect(
      prisma.$transaction((tx) =>
        routeTokens(tx, {
          tokenId: token.id,
          amountKwh: 50,
          target: { kind: "aggregator", name: "agg" },
        }),
      ),
    ).rejects.toBeInstanceOf(InsufficientTokensError);
  });

  it("уход в хранилище удержанию не мешает: баланс не меняется", async () => {
    await holdKwh(prisma, walletId, 95);
    const token = await prisma.energyToken.findFirstOrThrow({ where: { ownerWalletId: walletId } });
    const storage = await prisma.asset.create({
      data: {
        companyId: (await prisma.asset.findUniqueOrThrow({ where: { id: assetId } })).companyId,
        gridZoneId: zoneId,
        kind: "STORAGE",
        name: PREFIX + "battery",
        capacityKw: 10,
        storageKwh: 500,
        status: "ACTIVE",
      },
    });
    await prisma.$transaction((tx) =>
      routeTokens(tx, {
        tokenId: token.id,
        amountKwh: 50,
        target: { kind: "storage", assetId: storage.id },
      }),
    );
    const wallet = await prisma.wallet.findUniqueOrThrow({ where: { id: walletId } });
    expect(Number(wallet.kwhBalance)).toBe(100);
    await prisma.asset.delete({ where: { id: storage.id } });
  });
});
