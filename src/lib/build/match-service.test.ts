// Отклики на заявку о строительстве — ТЗ §50 (воронка), US-52.
//
// Правила, которые до этого прогона жили внутри четырёх серверных действий:
// откликнуться можно только на открытую заявку и только один раз; снять
// отклик — пока он ждёт ответа; принятый отклик закрывает заявку и отклоняет
// все остальные, в обеих таблицах — и подрядчиков, и производителей.

import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import {
  MatchError,
  acceptContractorClaim,
  acceptProducerClaim,
  expressContractorInterest,
  expressProducerInterest,
  withdrawContractorClaim,
  withdrawProducerClaim,
} from "./match-service";

const PREFIX = "test_match_";
const HANDLE = `${PREFIX}house`;
const CONTRACTOR = `${PREFIX}contractor`;

let ownerId: string;
let builderId: string;
let producerOwnerId: string;
let strangerId: string;
let contractorId: string;
let producerId: string;
let requestId: string;

async function wipe() {
  await prisma.producerBuildRequestClaim.deleteMany({
    where: { buildRequest: { user: { username: { startsWith: PREFIX } } } },
  });
  await prisma.buildRequestClaim.deleteMany({
    where: { buildRequest: { user: { username: { startsWith: PREFIX } } } },
  });
  await prisma.buildRequest.deleteMany({
    where: { user: { username: { startsWith: PREFIX } } },
  });
  await prisma.contractorMember.deleteMany({
    where: { contractor: { displayName: CONTRACTOR } },
  });
  await prisma.contractor.deleteMany({ where: { displayName: CONTRACTOR } });
  await prisma.producer.deleteMany({ where: { handle: HANDLE } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

async function newRequest(): Promise<string> {
  const created = await prisma.buildRequest.create({
    data: {
      userId: ownerId,
      source: "SOLAR",
      peakKw: 8,
      wantPowerbank: true,
      powerbankKwh: 20,
      wantEvCharger: false,
      evPublicForSale: false,
      country: "SK",
      city: "Košice",
      addressLine: "Hlavná 1",
      siteType: "PRIVATE_HOUSE",
      budget: "FROM_15K_TO_30K",
      timeline: "WITHIN_YEAR",
    },
  });
  return created.id;
}

beforeAll(async () => {
  await wipe();

  const user = (name: string) =>
    prisma.user.create({
      data: { username: `${PREFIX}${name}`, passwordHash: "x", name: "Test", phone: "+421000" },
    });
  ownerId = (await user("owner")).id;
  builderId = (await user("builder")).id;
  producerOwnerId = (await user("producerowner")).id;
  strangerId = (await user("stranger")).id;

  contractorId = (
    await prisma.contractor.create({
      data: {
        slug: CONTRACTOR,
        entityType: "LEGAL_ENTITY",
        displayName: CONTRACTOR,
        country: "SK",
        city: "Košice",
        bio: "Ставим панели и зарядки.",
        contactEmail: "match@example.com",
        contactPhone: "+421000000",
        status: "APPROVED",
        members: { create: { userId: builderId, role: "OWNER" } },
      },
    })
  ).id;

  producerId = (
    await prisma.producer.create({
      data: {
        slug: HANDLE,
        handle: HANDLE,
        displayName: "Match house",
        country: "SK",
        primarySource: "SOLAR",
        capacityKwh: 20,
        inverterKw: 10,
        rank: 1,
        claimedById: producerOwnerId,
        claimedAt: new Date(),
      },
    })
  ).id;
});

beforeEach(async () => {
  await prisma.producerBuildRequestClaim.deleteMany({});
  await prisma.buildRequestClaim.deleteMany({
    where: { buildRequest: { userId: ownerId } },
  });
  await prisma.buildRequest.deleteMany({ where: { userId: ownerId } });
  requestId = await newRequest();
});

afterAll(async () => {
  await wipe();
  await prisma.$disconnect();
});

describe("expressContractorInterest", () => {
  it("подрядчик откликается один раз", async () => {
    const claim = await expressContractorInterest({
      buildRequestId: requestId,
      contractorId,
      userId: builderId,
      message: "Сделаем за месяц.",
    });
    expect(claim.status).toBe("PENDING");

    await expect(
      expressContractorInterest({ buildRequestId: requestId, contractorId, userId: builderId }),
    ).rejects.toThrow(MatchError);
  });

  it("чужим подрядчиком не откликнуться", async () => {
    await expect(
      expressContractorInterest({
        buildRequestId: requestId,
        contractorId,
        userId: strangerId,
      }),
    ).rejects.toThrow(MatchError);
  });

  it("на закрытую заявку не откликнуться", async () => {
    await prisma.buildRequest.update({
      where: { id: requestId },
      data: { status: "CANCELLED" },
    });
    await expect(
      expressContractorInterest({ buildRequestId: requestId, contractorId, userId: builderId }),
    ).rejects.toThrow(MatchError);
  });
});

describe("withdrawContractorClaim", () => {
  it("снимается, пока ждёт ответа — и только раз", async () => {
    const claim = await expressContractorInterest({
      buildRequestId: requestId,
      contractorId,
      userId: builderId,
    });
    await withdrawContractorClaim({ claimId: claim.id, contractorId, userId: builderId });
    const row = await prisma.buildRequestClaim.findUniqueOrThrow({ where: { id: claim.id } });
    expect(row.status).toBe("WITHDRAWN");

    await expect(
      withdrawContractorClaim({ claimId: claim.id, contractorId, userId: builderId }),
    ).rejects.toThrow(MatchError);
  });
});

describe("acceptContractorClaim", () => {
  it("принятый отклик закрывает заявку и отклоняет остальные, включая производителей", async () => {
    const contractorClaim = await expressContractorInterest({
      buildRequestId: requestId,
      contractorId,
      userId: builderId,
    });
    const producerClaim = await expressProducerInterest({
      buildRequestId: requestId,
      producerId,
      userId: producerOwnerId,
    });

    await acceptContractorClaim(contractorClaim.id, ownerId);

    const request = await prisma.buildRequest.findUniqueOrThrow({ where: { id: requestId } });
    expect(request.status).toBe("MATCHED");
    expect(
      (await prisma.buildRequestClaim.findUniqueOrThrow({ where: { id: contractorClaim.id } }))
        .status,
    ).toBe("ACCEPTED");
    // Заявка одна, исполнитель один: остальные отклики получают ответ сразу.
    expect(
      (
        await prisma.producerBuildRequestClaim.findUniqueOrThrow({
          where: { id: producerClaim.id },
        })
      ).status,
    ).toBe("REJECTED");
  });

  it("чужую заявку не закрыть", async () => {
    const claim = await expressContractorInterest({
      buildRequestId: requestId,
      contractorId,
      userId: builderId,
    });
    await expect(acceptContractorClaim(claim.id, strangerId)).rejects.toThrow(MatchError);
  });
});

describe("acceptProducerClaim", () => {
  it("производитель принимается так же, и подрядчики получают отказ", async () => {
    const contractorClaim = await expressContractorInterest({
      buildRequestId: requestId,
      contractorId,
      userId: builderId,
    });
    const producerClaim = await expressProducerInterest({
      buildRequestId: requestId,
      producerId,
      userId: producerOwnerId,
    });

    await acceptProducerClaim(producerClaim.id, ownerId);

    expect(
      (await prisma.buildRequest.findUniqueOrThrow({ where: { id: requestId } })).status,
    ).toBe("MATCHED");
    expect(
      (await prisma.buildRequestClaim.findUniqueOrThrow({ where: { id: contractorClaim.id } }))
        .status,
    ).toBe("REJECTED");
  });

  it("снятый производителем отклик больше не принять", async () => {
    const claim = await expressProducerInterest({
      buildRequestId: requestId,
      producerId,
      userId: producerOwnerId,
    });
    await withdrawProducerClaim({ claimId: claim.id, producerId, userId: producerOwnerId });
    await expect(acceptProducerClaim(claim.id, ownerId)).rejects.toThrow(MatchError);
  });
});
