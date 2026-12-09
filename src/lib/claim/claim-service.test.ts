// Заявка на владение объектом — ТЗ §12 (производитель), §28 (сеть).
//
// Правило до этого прогона жило внутри двух серверных действий страницы:
// заявить можно только незаявленное, адрес почты должен совпадать с доменом
// сайта объекта, код живёт полчаса и тратится один раз.

import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import { ClaimError, claimByCode, requestClaim } from "./claim-service";

const PREFIX = "test_claimsrv_";
const HANDLE = `${PREFIX}house`;
const SLUG = `${PREFIX}net`;

let userId: string;
let strangerId: string;
let producerId: string;
let operatorId: string;

async function wipe() {
  await prisma.claimToken.deleteMany({
    where: { user: { username: { startsWith: PREFIX } } },
  });
  await prisma.producerProfile.deleteMany({ where: { producer: { handle: HANDLE } } });
  await prisma.producer.deleteMany({ where: { handle: HANDLE } });
  await prisma.chargerOperator.deleteMany({ where: { slug: SLUG } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

beforeAll(async () => {
  await wipe();
  const user = (name: string) =>
    prisma.user.create({ data: { username: `${PREFIX}${name}`, passwordHash: "x" } });
  userId = (await user("claimer")).id;
  strangerId = (await user("stranger")).id;
});

beforeEach(async () => {
  await prisma.claimToken.deleteMany({});
  await prisma.producerProfile.deleteMany({ where: { producer: { handle: HANDLE } } });
  await prisma.producer.deleteMany({ where: { handle: HANDLE } });
  await prisma.chargerOperator.deleteMany({ where: { slug: SLUG } });

  producerId = (
    await prisma.producer.create({
      data: {
        slug: HANDLE,
        handle: HANDLE,
        displayName: "Claim house",
        country: "SK",
        primarySource: "SOLAR",
        capacityKwh: 20,
        inverterKw: 10,
        rank: 1,
        profile: { create: { website: "https://claimhouse.example" } },
      },
    })
  ).id;

  operatorId = (
    await prisma.chargerOperator.create({
      data: {
        slug: SLUG,
        displayName: "Claim network",
        websiteUrl: "https://claimnet.example",
      },
    })
  ).id;
});

afterAll(async () => {
  await wipe();
  await prisma.$disconnect();
});

describe("requestClaim", () => {
  it("выписывает код на адрес в домене сайта объекта", async () => {
    const token = await requestClaim(userId, {
      entityType: "PRODUCER",
      entityId: producerId,
      email: "owner@claimhouse.example",
      locale: "ru",
    });
    expect(token).toHaveLength(6);
    const row = await prisma.claimToken.findFirstOrThrow({ where: { userId } });
    expect(row.email).toBe("owner@claimhouse.example");
    expect(row.expiresAt.getTime()).toBeGreaterThan(Date.now());
  });

  it("чужой домен не принимается — это и есть доказательство владения", async () => {
    await expect(
      requestClaim(userId, {
        entityType: "PRODUCER",
        entityId: producerId,
        email: "owner@gmail.example",
        locale: "ru",
      }),
    ).rejects.toThrow(ClaimError);
  });

  it("уже заявленный объект не заявить второй раз", async () => {
    await prisma.chargerOperator.update({
      where: { id: operatorId },
      data: { claimedById: strangerId, claimedAt: new Date() },
    });
    await expect(
      requestClaim(userId, {
        entityType: "CHARGER_OPERATOR",
        entityId: operatorId,
        email: "ops@claimnet.example",
        locale: "ru",
      }),
    ).rejects.toThrow(ClaimError);
  });

  it("несуществующего объекта нет", async () => {
    await expect(
      requestClaim(userId, {
        entityType: "PRODUCER",
        entityId: "nope",
        email: "owner@claimhouse.example",
        locale: "ru",
      }),
    ).rejects.toThrow(ClaimError);
  });
});

describe("claimByCode", () => {
  it("верный код отдаёт объект заявителю и тратится", async () => {
    const code = await requestClaim(userId, {
      entityType: "CHARGER_OPERATOR",
      entityId: operatorId,
      email: "ops@claimnet.example",
      locale: "ru",
    });

    await claimByCode(userId, {
      entityType: "CHARGER_OPERATOR",
      entityId: operatorId,
      code,
    });

    const operator = await prisma.chargerOperator.findUniqueOrThrow({
      where: { id: operatorId },
    });
    expect(operator.claimedById).toBe(userId);
    expect(
      (await prisma.claimToken.findFirstOrThrow({ where: { token: code } })).consumedAt,
    ).not.toBeNull();

    // Второй раз тем же кодом — нет.
    await expect(
      claimByCode(userId, { entityType: "CHARGER_OPERATOR", entityId: operatorId, code }),
    ).rejects.toThrow(ClaimError);
  });

  it("чужой код не работает: он выписан не этому человеку", async () => {
    const code = await requestClaim(userId, {
      entityType: "PRODUCER",
      entityId: producerId,
      email: "owner@claimhouse.example",
      locale: "ru",
    });
    await expect(
      claimByCode(strangerId, { entityType: "PRODUCER", entityId: producerId, code }),
    ).rejects.toThrow(ClaimError);
  });

  it("просроченный код не работает", async () => {
    const code = await requestClaim(userId, {
      entityType: "PRODUCER",
      entityId: producerId,
      email: "owner@claimhouse.example",
      locale: "ru",
    });
    await prisma.claimToken.updateMany({
      where: { token: code },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    await expect(
      claimByCode(userId, { entityType: "PRODUCER", entityId: producerId, code }),
    ).rejects.toThrow(ClaimError);
  });
});
