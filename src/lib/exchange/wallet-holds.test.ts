import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";

import {
  freeKwh,
  holdFiat,
  holdKwh,
  lockWallets,
  releaseFiat,
  releaseKwh,
} from "./wallet-holds";

const PREFIX = "holds-test-";
const ZONE = "HOLDSTEST";

let zoneId = "";
let walletId = "";
let otherWalletId = "";

async function cleanup() {
  await prisma.wallet.deleteMany({ where: { zone: { code: ZONE } } });
  await prisma.gridZone.deleteMany({ where: { code: ZONE } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

beforeAll(async () => {
  await cleanup();
  zoneId = (
    await prisma.gridZone.create({
      data: { code: ZONE, country: "SK", name: PREFIX + "zone", currency: "EUR" },
    })
  ).id;
  const one = await prisma.user.create({
    data: { username: PREFIX + "one", passwordHash: "x" },
  });
  const two = await prisma.user.create({
    data: { username: PREFIX + "two", passwordHash: "x" },
  });
  walletId = (
    await prisma.wallet.create({ data: { ownerUserId: one.id, zoneId, currency: "EUR" } })
  ).id;
  otherWalletId = (
    await prisma.wallet.create({ data: { ownerUserId: two.id, zoneId, currency: "EUR" } })
  ).id;
});

afterAll(cleanup);

beforeEach(async () => {
  await prisma.wallet.updateMany({
    where: { zoneId },
    data: { kwhBalance: 100, heldKwh: 0, fiatBalance: 50, reservedFiat: 0 },
  });
});

describe("§17: свободные кВт·ч — баланс минус удержанное", () => {
  it("freeKwh вычитает удержание", () => {
    expect(freeKwh({ kwhBalance: 10, heldKwh: 4 })).toBe(6);
  });

  it("freeKwh никогда не отрицателен", () => {
    expect(freeKwh({ kwhBalance: 1, heldKwh: 3 })).toBe(0);
  });

  it("удержание уменьшает свободные кВт·ч и не трогает баланс", async () => {
    expect(await holdKwh(prisma, walletId, 30)).toBe(true);
    const wallet = await prisma.wallet.findUniqueOrThrow({ where: { id: walletId } });
    expect(Number(wallet.heldKwh)).toBe(30);
    expect(Number(wallet.kwhBalance)).toBe(100);
    expect(freeKwh(wallet)).toBe(70);
  });

  it("удержать больше свободного нельзя — и ничего не меняется", async () => {
    expect(await holdKwh(prisma, walletId, 60)).toBe(true);
    expect(await holdKwh(prisma, walletId, 60)).toBe(false);
    const wallet = await prisma.wallet.findUniqueOrThrow({ where: { id: walletId } });
    expect(Number(wallet.heldKwh)).toBe(60);
  });

  it("возврат освобождает ровно столько же и не уходит ниже нуля", async () => {
    await holdKwh(prisma, walletId, 40);
    await releaseKwh(prisma, walletId, 15);
    let wallet = await prisma.wallet.findUniqueOrThrow({ where: { id: walletId } });
    expect(Number(wallet.heldKwh)).toBe(25);

    await releaseKwh(prisma, walletId, 1000);
    wallet = await prisma.wallet.findUniqueOrThrow({ where: { id: walletId } });
    expect(Number(wallet.heldKwh)).toBe(0);
  });

  it("два одновременных удержания на одни и те же кВт·ч: проходит одно", async () => {
    const [first, second] = await Promise.all([
      holdKwh(prisma, walletId, 70),
      holdKwh(prisma, walletId, 70),
    ]);
    expect([first, second].filter(Boolean)).toHaveLength(1);
    const wallet = await prisma.wallet.findUniqueOrThrow({ where: { id: walletId } });
    expect(Number(wallet.heldKwh)).toBe(70);
  });

  it("неположительное удержание — ошибка, а не тихое ничего", async () => {
    await expect(holdKwh(prisma, walletId, 0)).rejects.toBeInstanceOf(RangeError);
    await expect(holdKwh(prisma, walletId, -1)).rejects.toBeInstanceOf(RangeError);
  });
});

describe("§12 US-06: удержание денег тем же механизмом", () => {
  it("удерживает и возвращает", async () => {
    expect(await holdFiat(prisma, walletId, 20)).toBe(true);
    expect(await holdFiat(prisma, walletId, 40)).toBe(false);
    await releaseFiat(prisma, walletId, 20);
    const wallet = await prisma.wallet.findUniqueOrThrow({ where: { id: walletId } });
    expect(Number(wallet.reservedFiat)).toBe(0);
  });

  it("два одновременных удержания денег: проходит одно", async () => {
    const [first, second] = await Promise.all([
      holdFiat(prisma, walletId, 30),
      holdFiat(prisma, walletId, 30),
    ]);
    expect([first, second].filter(Boolean)).toHaveLength(1);
  });
});

describe("замок на кошельки берётся в одном порядке", () => {
  it("два встречных перевода не встают во взаимную блокировку", async () => {
    const both = [walletId, otherWalletId];
    await Promise.all([
      prisma.$transaction(async (tx) => {
        await lockWallets(tx, both);
        await tx.wallet.update({ where: { id: walletId }, data: { kwhBalance: 99 } });
      }),
      prisma.$transaction(async (tx) => {
        await lockWallets(tx, [...both].reverse());
        await tx.wallet.update({ where: { id: otherWalletId }, data: { kwhBalance: 98 } });
      }),
    ]);
    const wallet = await prisma.wallet.findUniqueOrThrow({ where: { id: walletId } });
    expect(Number(wallet.kwhBalance)).toBe(99);
  });
});
