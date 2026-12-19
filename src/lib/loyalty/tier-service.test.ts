import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";

import {
  TierRejectedError,
  assignTier,
  readClientTier,
  readTiers,
  saveTier,
} from "./tier-service";

const PREFIX = "test-tier-";

let adminId = "";
let clientId = "";

async function cleanup() {
  await prisma.loyaltyMembership.deleteMany({
    where: { user: { username: { startsWith: PREFIX } } },
  });
  await prisma.loyaltyTier.deleteMany({ where: { name: { startsWith: PREFIX } } });
  await prisma.auditLog.deleteMany({ where: { entity: { in: ["LoyaltyTier", "LoyaltyMembership"] }, actor: { startsWith: `user:${PREFIX}` } } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

beforeEach(async () => {
  await cleanup();
  adminId = (await prisma.user.create({ data: { username: `${PREFIX}admin` } })).id;
  clientId = (await prisma.user.create({ data: { username: `${PREFIX}client` } })).id;
});
afterAll(cleanup);

const tier = (over: Partial<Parameters<typeof saveTier>[0]> = {}) =>
  saveTier({
    name: `${PREFIX}base`,
    rank: 0,
    clientSharePct: 60,
    isDefault: true,
    active: true,
    actorId: adminId,
    ...over,
  });

describe("saveTier", () => {
  it("заводит уровень и пишет журнал", async () => {
    const row = await tier();
    expect(Number(row.clientSharePct)).toBe(60);
    const audit = await prisma.auditLog.findFirst({
      where: { entity: "LoyaltyTier", entityId: row.id },
    });
    expect(audit).not.toBeNull();
  });

  it("правит существующий уровень по идентификатору", async () => {
    const row = await tier();
    const updated = await tier({ id: row.id, clientSharePct: 75 });
    expect(updated.id).toBe(row.id);
    expect(Number(updated.clientSharePct)).toBe(75);
  });

  it("уровень по умолчанию ровно один: новый снимает признак со старого", async () => {
    const first = await tier();
    await tier({ name: `${PREFIX}gold`, rank: 10, clientSharePct: 80 });
    const was = await prisma.loyaltyTier.findUniqueOrThrow({ where: { id: first.id } });
    expect(was.isDefault).toBe(false);
    expect(
      await prisma.loyaltyTier.count({ where: { name: { startsWith: PREFIX }, isDefault: true } }),
    ).toBe(1);
  });

  it("доля вне ста процентов отклоняется", async () => {
    await expect(tier({ clientSharePct: 140 })).rejects.toThrow(TierRejectedError);
  });

  it("уровень без имени отклоняется", async () => {
    await expect(tier({ name: "  " })).rejects.toThrow(TierRejectedError);
  });
});

describe("assignTier и readClientTier", () => {
  it("присвоение пишет основание, автора и журнал", async () => {
    const row = await tier();
    await assignTier({ userId: clientId, tierId: row.id, actorId: adminId, reason: "проба" });
    const membership = await prisma.loyaltyMembership.findUniqueOrThrow({
      where: { userId: clientId },
    });
    expect(membership.reason).toBe("проба");
    expect(membership.assignedById).toBe(adminId);
    const audit = await prisma.auditLog.findFirst({
      where: { entity: "LoyaltyMembership", entityId: membership.id },
    });
    expect(audit).not.toBeNull();
  });

  it("второе присвоение меняет уровень, а не заводит второй", async () => {
    const base = await tier();
    const gold = await tier({ name: `${PREFIX}gold`, rank: 10, clientSharePct: 80, isDefault: false });
    await assignTier({ userId: clientId, tierId: base.id, actorId: adminId });
    await assignTier({ userId: clientId, tierId: gold.id, actorId: adminId });
    expect(await prisma.loyaltyMembership.count({ where: { userId: clientId } })).toBe(1);
    expect((await readClientTier(clientId))!.name).toBe(`${PREFIX}gold`);
  });

  it("у клиента без присвоения действует уровень по умолчанию", async () => {
    await tier();
    expect((await readClientTier(clientId))!.clientSharePct).toBe(60);
  });

  it("выключенный уровень по умолчанию не навязывается", async () => {
    await tier({ active: false });
    expect(await readClientTier(clientId)).toBeNull();
  });

  it("нет ни присвоения, ни уровня по умолчанию — доля неизвестна, а не ноль", async () => {
    expect(await readClientTier(clientId)).toBeNull();
  });

  it("присвоение несуществующего уровня отклоняется", async () => {
    await expect(
      assignTier({ userId: clientId, tierId: "нет-такого", actorId: adminId }),
    ).rejects.toThrow(TierRejectedError);
  });
});

describe("readTiers", () => {
  it("идут по рангу, старшие ниже", async () => {
    await tier();
    await tier({ name: `${PREFIX}gold`, rank: 10, clientSharePct: 80, isDefault: false });
    const rows = (await readTiers()).filter((t) => t.name.startsWith(PREFIX));
    expect(rows.map((t) => t.rank)).toEqual([0, 10]);
  });
});
