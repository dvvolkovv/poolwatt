// Карточка производителя — ТЗ §12, US-02.
//
// Правило «карточку правит тот, кто заявил объект своим» до этого прогона
// жило внутри серверного действия страницы, и `PATCH /v1/producers/{id}`
// переспросить его было нечем.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import {
  ProducerCardError,
  saveProducerCard,
  saveProducerProfile,
  unlinkProducerClaim,
} from "./producer-card";

const PREFIX = "test_prodcard_";
const HANDLE = `${PREFIX}house`;

let ownerId: string;
let strangerId: string;
let producerId: string;

async function wipe() {
  await prisma.producerProfile.deleteMany({ where: { producer: { handle: HANDLE } } });
  await prisma.producer.deleteMany({ where: { handle: HANDLE } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

beforeAll(async () => {
  await wipe();
  const user = (name: string) =>
    prisma.user.create({ data: { username: `${PREFIX}${name}`, passwordHash: "x" } });
  ownerId = (await user("owner")).id;
  strangerId = (await user("stranger")).id;

  producerId = (
    await prisma.producer.create({
      data: {
        slug: HANDLE,
        handle: HANDLE,
        displayName: "Producer card house",
        country: "SK",
        primarySource: "SOLAR",
        capacityKwh: 20,
        inverterKw: 10,
        rank: 1,
        claimedById: ownerId,
        claimedAt: new Date(),
      },
    })
  ).id;
});

afterAll(async () => {
  await wipe();
  await prisma.$disconnect();
});

describe("saveProducerCard", () => {
  it("владелец правит карточку; пустая строка — это «не указано»", async () => {
    const saved = await saveProducerCard(producerId, ownerId, {
      displayName: "Renamed house",
      bio: "Дом с батареей на крыше.",
      websiteUrl: "",
    });
    expect(saved.displayName).toBe("Renamed house");
    expect(saved.websiteUrl).toBeNull();
  });

  it("чужую карточку не тронуть, несуществующую — тоже", async () => {
    await expect(
      saveProducerCard(producerId, strangerId, { displayName: "Theirs now" }),
    ).rejects.toThrow(ProducerCardError);
    await expect(
      saveProducerCard("nope", ownerId, { displayName: "Nowhere" }),
    ).rejects.toThrow(ProducerCardError);

    const row = await prisma.producer.findUniqueOrThrow({ where: { id: producerId } });
    expect(row.displayName).toBe("Renamed house");
  });
});

describe("saveProducerProfile", () => {
  it("профиль создаётся и правится одной записью", async () => {
    await saveProducerProfile(producerId, ownerId, { description: "Первая версия", founded: 2019 });
    await saveProducerProfile(producerId, ownerId, { description: "Вторая версия" });

    expect(await prisma.producerProfile.count({ where: { producerId } })).toBe(1);
    const row = await prisma.producerProfile.findUniqueOrThrow({ where: { producerId } });
    expect(row.description).toBe("Вторая версия");
    // Не присланное поле остаётся прежним: правка описания не стирает год.
    expect(row.founded).toBe(2019);
  });
});

describe("unlinkProducerClaim", () => {
  it("отвязка закрывает кабинет и возвращает объект в общий список", async () => {
    await unlinkProducerClaim(producerId, ownerId);
    const row = await prisma.producer.findUniqueOrThrow({ where: { id: producerId } });
    expect(row.claimedById).toBeNull();
    expect(row.claimedAt).toBeNull();

    // После отвязки править нечего: кабинета больше нет.
    await expect(
      saveProducerCard(producerId, ownerId, { displayName: "Still mine?" }),
    ).rejects.toThrow(ProducerCardError);
  });
});
