// Кабинет подрядчика — ТЗ §50, US-52.
//
// Правила, которые до этого прогона жили внутри серверного действия: заявку
// подрядчика правит только её владелец и только пока она на проверке; адрес
// (slug) не повторяется; поля зарядок не остаются от прошлого ответа, если
// подрядчик сказал, что зарядками не занимается.

import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import {
  ContractorError,
  createContractor,
  updateContractor,
  withdrawContractor,
} from "./contractor-service";

const PREFIX = "test_contrserv_";
const NAME = "Contractor service co";

let ownerId: string;
let strangerId: string;

const INPUT = {
  entityType: "LEGAL_ENTITY" as const,
  displayName: NAME,
  legalName: "Contractor service s.r.o.",
  registrationNumber: "12345678",
  country: "SK",
  city: "Košice",
  workCategories: ["INSTALLATION" as const],
  renewableTypes: ["SOLAR" as const],
  countriesServed: ["SK"],
  bio: "Ставим панели, накопители и зарядные станции по всей восточной Словакии уже двенадцать лет, своими монтажниками и своим проектировщиком.",
  contactEmail: "contractor-service@example.com",
  contactPhone: "+421900111222",
  providesEvCharging: false,
};

async function wipe() {
  await prisma.contractorMember.deleteMany({
    where: { contractor: { displayName: { startsWith: NAME } } },
  });
  await prisma.contractor.deleteMany({ where: { displayName: { startsWith: NAME } } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

beforeAll(async () => {
  await wipe();
  const user = (name: string) =>
    prisma.user.create({ data: { username: `${PREFIX}${name}`, passwordHash: "x" } });
  ownerId = (await user("owner")).id;
  strangerId = (await user("stranger")).id;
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

describe("createContractor", () => {
  it("заводит заявку на проверку и делает заявителя владельцем", async () => {
    const created = await createContractor(ownerId, INPUT);
    expect(created.status).toBe("PENDING");
    const member = await prisma.contractorMember.findUniqueOrThrow({
      where: { contractorId_userId: { contractorId: created.id, userId: ownerId } },
    });
    expect(member.role).toBe("OWNER");
  });

  it("второй подрядчик с тем же именем получает свой адрес", async () => {
    const first = await createContractor(ownerId, INPUT);
    const second = await createContractor(strangerId, INPUT);
    expect(second.slug).not.toBe(first.slug);
  });

  it("слишком короткий рассказ о себе не принимается", async () => {
    await expect(createContractor(ownerId, { ...INPUT, bio: "Ставим панели." })).rejects.toThrow(
      ContractorError,
    );
  });
});

describe("updateContractor", () => {
  it("правит владелец, пока заявка на проверке", async () => {
    const created = await createContractor(ownerId, INPUT);

    const updated = await updateContractor(created.id, ownerId, { ...INPUT, city: "Prešov" });
    expect(updated.city).toBe("Prešov");

    await expect(updateContractor(created.id, strangerId, INPUT)).rejects.toThrow(
      ContractorError,
    );

    await prisma.contractor.update({ where: { id: created.id }, data: { status: "APPROVED" } });
    await expect(updateContractor(created.id, ownerId, INPUT)).rejects.toThrow(ContractorError);
  });

  it("отказ от зарядок стирает поля зарядок, а не оставляет прошлый ответ", async () => {
    const created = await createContractor(ownerId, {
      ...INPUT,
      providesEvCharging: true,
      evPowerSource: "RENEWABLE_ONLY",
      evStationCount: 4,
      evConnectorTypes: ["CCS2"],
      evPowerLevels: ["DC_FAST"],
      evUsageType: "PUBLIC",
      evMaxPowerKw: 150,
      evDescription:
        "Четыре станции на парковке торгового центра, две из них быстрые, работают круглосуточно.",
    });
    expect(created.evStationCount).toBe(4);

    const updated = await updateContractor(created.id, ownerId, {
      ...INPUT,
      providesEvCharging: false,
    });
    expect(updated.evStationCount).toBeNull();
    expect(updated.evConnectorTypes).toEqual([]);
    expect(updated.evPowerSource).toBeNull();
  });
});

describe("withdrawContractor", () => {
  it("снимается с проверки владельцем; одобренную не снять", async () => {
    const created = await createContractor(ownerId, INPUT);

    await expect(withdrawContractor(created.id, strangerId)).rejects.toThrow(ContractorError);

    await withdrawContractor(created.id, ownerId);
    expect(await prisma.contractor.count({ where: { id: created.id } })).toBe(0);

    const second = await createContractor(ownerId, INPUT);
    await prisma.contractor.update({ where: { id: second.id }, data: { status: "APPROVED" } });
    await expect(withdrawContractor(second.id, ownerId)).rejects.toThrow(ContractorError);
  });
});
