// Заявка о строительстве — ТЗ §50, US-52.
//
// Правила, которые до этого прогона жили внутри серверного действия:
// заявку правит только её хозяин и только пока она открыта; отмена
// повторяется без вреда, но выполненную не отменить; имя и телефон нужны,
// и заявка их запоминает в профиле — следующая заполнится сама.

import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import { RequestError, cancelRequest, createRequest, updateRequest } from "./request-service";

const PREFIX = "test_breq_";

let ownerId: string;
let strangerId: string;
let namelessId: string;

const INPUT = {
  source: "SOLAR" as const,
  peakKw: 8,
  wantPowerbank: true,
  powerbankKwh: 20,
  wantEvCharger: false,
  evPublicForSale: false,
  country: "SK",
  city: "Košice",
  addressLine: "Hlavná 1",
  siteType: "PRIVATE_HOUSE" as const,
  roofOrientation: "S" as const,
  budget: "FROM_15K_TO_30K" as const,
  timeline: "WITHIN_YEAR" as const,
};

async function wipe() {
  await prisma.buildRequest.deleteMany({
    where: { user: { username: { startsWith: PREFIX } } },
  });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

beforeAll(async () => {
  await wipe();
  ownerId = (
    await prisma.user.create({
      data: {
        username: `${PREFIX}owner`,
        passwordHash: "x",
        name: "Хозяин дома",
        phone: "+421900000",
      },
    })
  ).id;
  strangerId = (
    await prisma.user.create({ data: { username: `${PREFIX}stranger`, passwordHash: "x" } })
  ).id;
  namelessId = (
    await prisma.user.create({ data: { username: `${PREFIX}nameless`, passwordHash: "x" } })
  ).id;
});

beforeEach(async () => {
  await prisma.buildRequest.deleteMany({
    where: { user: { username: { startsWith: PREFIX } } },
  });
});

afterAll(async () => {
  await wipe();
  await prisma.$disconnect();
});

describe("createRequest", () => {
  it("заявка заводится и берёт контакты из профиля", async () => {
    const created = await createRequest(ownerId, INPUT);
    expect(created.status).toBe("OPEN");
    expect(Number(created.peakKw)).toBe(8);
  });

  it("без имени и телефона заявку не принять: подрядчику некуда звонить", async () => {
    await expect(createRequest(namelessId, INPUT)).rejects.toThrow(RequestError);
  });

  it("присланные контакты запоминаются в профиле — следующая заполнится сама", async () => {
    await createRequest(namelessId, { ...INPUT, name: "Новый хозяин", phone: "+421911111" });
    const user = await prisma.user.findUniqueOrThrow({ where: { id: namelessId } });
    expect(user.name).toBe("Новый хозяин");
    expect(user.phone).toBe("+421911111");
  });

  it("накопитель без ёмкости — не заявка, а пожелание", async () => {
    await expect(
      createRequest(ownerId, { ...INPUT, powerbankKwh: undefined }),
    ).rejects.toThrow(RequestError);
  });
});

describe("updateRequest", () => {
  it("правит хозяин, пока заявка открыта", async () => {
    const created = await createRequest(ownerId, INPUT);
    const updated = await updateRequest(created.id, ownerId, { ...INPUT, peakKw: 12 });
    expect(Number(updated.peakKw)).toBe(12);

    await expect(updateRequest(created.id, strangerId, INPUT)).rejects.toThrow(RequestError);

    await prisma.buildRequest.update({ where: { id: created.id }, data: { status: "MATCHED" } });
    await expect(updateRequest(created.id, ownerId, INPUT)).rejects.toThrow(RequestError);
  });
});

describe("cancelRequest", () => {
  it("отмена повторяется без вреда, выполненную не отменить", async () => {
    const created = await createRequest(ownerId, INPUT);
    await cancelRequest(created.id, ownerId);
    expect(
      (await prisma.buildRequest.findUniqueOrThrow({ where: { id: created.id } })).status,
    ).toBe("CANCELLED");
    // Второй раз — то же состояние, а не ошибка: кнопку нажали дважды.
    await cancelRequest(created.id, ownerId);

    const other = await createRequest(ownerId, INPUT);
    await prisma.buildRequest.update({ where: { id: other.id }, data: { status: "FULFILLED" } });
    await expect(cancelRequest(other.id, ownerId)).rejects.toThrow(RequestError);
  });
});
