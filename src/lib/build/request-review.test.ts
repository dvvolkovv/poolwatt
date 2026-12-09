// Решение оператора платформы по заявке о строительстве — ТЗ §50.
//
// Правило до этого прогона жило внутри админского серверного действия:
// какие переходы состояния разрешены и когда записка обязательна.

import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import { BuildReviewError, reviewBuildRequest } from "./request-review";

const PREFIX = "test_breqrev_";

let operatorId: string;
let ownerId: string;

async function wipe() {
  await prisma.buildRequest.deleteMany({
    where: { user: { username: { startsWith: PREFIX } } },
  });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

async function newRequest(status: "OPEN" | "MATCHED" | "FULFILLED" = "OPEN") {
  return prisma.buildRequest.create({
    data: {
      userId: ownerId,
      status,
      source: "SOLAR",
      peakKw: 8,
      wantPowerbank: false,
      wantEvCharger: false,
      evPublicForSale: false,
      country: "SK",
      city: "Košice",
      addressLine: "Hlavná 1",
      siteType: "PRIVATE_HOUSE",
      roofOrientation: "S",
      budget: "FROM_15K_TO_30K",
      timeline: "WITHIN_YEAR",
    },
  });
}

beforeAll(async () => {
  await wipe();
  operatorId = (
    await prisma.user.create({
      data: { username: `${PREFIX}operator`, passwordHash: "x", role: "ADMIN" },
    })
  ).id;
  ownerId = (
    await prisma.user.create({ data: { username: `${PREFIX}owner`, passwordHash: "x" } })
  ).id;
});

beforeEach(async () => {
  await prisma.buildRequest.deleteMany({ where: { userId: ownerId } });
});

afterAll(async () => {
  await wipe();
  await prisma.$disconnect();
});

describe("reviewBuildRequest", () => {
  it("открытую заявку оператор сводит с исполнителем, записав чем", async () => {
    const request = await newRequest();
    const decided = await reviewBuildRequest(request.id, operatorId, {
      status: "MATCHED",
      note: "Свели с подрядчиком из Кошице.",
    });
    expect(decided.status).toBe("MATCHED");
    expect(decided.statusChangedById).toBe(operatorId);
  });

  it("сведённую заявку закрывает выполненной — здесь записка не нужна", async () => {
    const request = await newRequest("MATCHED");
    const decided = await reviewBuildRequest(request.id, operatorId, { status: "FULFILLED" });
    expect(decided.status).toBe("FULFILLED");
  });

  it("отмена без причины не проходит", async () => {
    const request = await newRequest();
    await expect(
      reviewBuildRequest(request.id, operatorId, { status: "CANCELLED" }),
    ).rejects.toThrow(BuildReviewError);
  });

  it("выполненную заявку больше не двигать", async () => {
    const request = await newRequest("FULFILLED");
    await expect(
      reviewBuildRequest(request.id, operatorId, { status: "CANCELLED", note: "Поздно." }),
    ).rejects.toThrow(BuildReviewError);
  });

  it("несуществующей заявки нет", async () => {
    await expect(
      reviewBuildRequest("nope", operatorId, { status: "FULFILLED" }),
    ).rejects.toThrow(BuildReviewError);
  });
});
