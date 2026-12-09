// Решение оператора платформы по подрядчику — ТЗ §50, §9.
//
// Правило до этого прогона жило внутри админского серверного действия:
// разрешённые переходы состояния и обязательная записка. Проверяется оно,
// потому что метод `/v1` и страница должны отвечать одинаково.

import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import { ContractorReviewError, reviewContractor } from "./contractor-review";

const PREFIX = "test_contrrev_";
const NAME = "Contractor review co";

let operatorId: string;
let ownerId: string;

async function wipe() {
  await prisma.contractorMember.deleteMany({
    where: { contractor: { displayName: { startsWith: NAME } } },
  });
  await prisma.contractor.deleteMany({ where: { displayName: { startsWith: NAME } } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

async function newContractor(status: "PENDING" | "APPROVED" = "PENDING") {
  return prisma.contractor.create({
    data: {
      slug: `${PREFIX}${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      entityType: "LEGAL_ENTITY",
      displayName: NAME,
      legalName: "Contractor review s.r.o.",
      registrationNumber: "12345678",
      country: "SK",
      city: "Košice",
      bio: "Ставим панели и зарядки.",
      contactEmail: "review@example.com",
      contactPhone: "+421900000",
      status,
      members: { create: { userId: ownerId, role: "OWNER" } },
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
  await prisma.contractorMember.deleteMany({
    where: { contractor: { displayName: { startsWith: NAME } } },
  });
  await prisma.contractor.deleteMany({ where: { displayName: { startsWith: NAME } } });
});

afterAll(async () => {
  await wipe();
  await prisma.$disconnect();
});

describe("reviewContractor", () => {
  it("одобряет заявку с запиской и запоминает, кто решил", async () => {
    const contractor = await newContractor();
    const decided = await reviewContractor(contractor.id, operatorId, {
      status: "APPROVED",
      note: "Документы в порядке, две проверенные стройки.",
    });
    expect(decided.status).toBe("APPROVED");
    expect(decided.reviewedById).toBe(operatorId);
    expect(decided.reviewedAt).not.toBeNull();
  });

  it("без записки решения не принимает — подрядчику нужно знать почему", async () => {
    const contractor = await newContractor();
    await expect(
      reviewContractor(contractor.id, operatorId, { status: "REJECTED", note: "  " }),
    ).rejects.toThrow(ContractorReviewError);
    expect(
      (await prisma.contractor.findUniqueOrThrow({ where: { id: contractor.id } })).status,
    ).toBe("PENDING");
  });

  it("уже решённую заявку второй раз не решить", async () => {
    const contractor = await newContractor("APPROVED");
    await expect(
      reviewContractor(contractor.id, operatorId, { status: "REJECTED", note: "Передумали." }),
    ).rejects.toThrow(ContractorReviewError);
  });

  it("несуществующей заявки нет", async () => {
    await expect(
      reviewContractor("nope", operatorId, { status: "APPROVED", note: "Ок." }),
    ).rejects.toThrow(ContractorReviewError);
  });
});
