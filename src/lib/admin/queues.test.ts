// Списки очередей оператора платформы — ТЗ §9, §29.4, §41, §46, §50.
//
// До этого прогона эти списки жили внутри шести админских страниц, и метод
// `/v1` переспросить их было нечем. Проверяется главное свойство очереди: в
// ней стоит только то, что действительно ждёт решения — черновик пункта и
// черновик материала не ждут, их автор ещё не отправил.
//
// Числа очередей считает `readAdminQueues` в `overview.ts` — одно число на
// карточке панели и в ответе метода; здесь только списки.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import {
  readContentQueue,
  readListingQueue,
  readPointQueue,
} from "./queues";

const PREFIX = "test_queues_";
const SLUG = `${PREFIX}net`;
const COMPANY = "Queues test s.r.o.";

let ownerId: string;
let operatorId: string;

async function wipe() {
  await prisma.marketingContent.deleteMany({ where: { operator: { slug: SLUG } } });
  await prisma.acceptancePoint.deleteMany({ where: { operator: { slug: SLUG } } });
  await prisma.chargerOperator.deleteMany({ where: { slug: SLUG } });
  await prisma.listingApplication.deleteMany({ where: { company: { legalName: COMPANY } } });
  await prisma.company.deleteMany({ where: { legalName: COMPANY } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

beforeAll(async () => {
  await wipe();

  ownerId = (
    await prisma.user.create({ data: { username: `${PREFIX}owner`, passwordHash: "x" } })
  ).id;

  const operator = await prisma.chargerOperator.create({
    data: {
      slug: SLUG,
      displayName: "Queues network",
      claimedById: ownerId,
      claimedAt: new Date(),
    },
  });
  operatorId = operator.id;

  const point = (name: string, status: "DRAFT" | "REVIEW") =>
    prisma.acceptancePoint.create({
      data: {
        operatorId,
        type: "CHARGING_STATION",
        name,
        status,
        country: "SK",
        city: "Košice",
        ...(status === "REVIEW" ? { submittedAt: new Date() } : {}),
      },
    });
  await point("Queues point waiting", "REVIEW");
  await point("Queues point draft", "DRAFT");

  const content = (title: string, status: "DRAFT" | "REVIEW") =>
    prisma.marketingContent.create({
      data: {
        operatorId,
        type: "NEWS",
        title,
        body: "Текст новости.",
        status,
        ...(status === "REVIEW" ? { submittedAt: new Date() } : {}),
      },
    });
  await content("Queues content waiting", "REVIEW");
  await content("Queues content draft", "DRAFT");

  const company = await prisma.company.create({
    data: {
      legalName: COMPANY,
      country: "SK",
      regNumber: "QUEUETEST",
      type: "PRODUCER",
      ownerUserId: ownerId,
    },
  });
  await prisma.listingApplication.create({
    data: { companyId: company.id, status: "SUBMITTED", submittedAt: new Date() },
  });
});

afterAll(async () => {
  await wipe();
  await prisma.$disconnect();
});

describe("readPointQueue", () => {
  it("в очереди стоит отправленный пункт, черновик — нет", async () => {
    const waiting = await readPointQueue("REVIEW");
    const names = waiting.map((p) => p.name);
    expect(names).toContain("Queues point waiting");
    expect(names).not.toContain("Queues point draft");
  });

  it("у строки очереди есть то, по чему принимают решение", async () => {
    const row = (await readPointQueue("REVIEW")).find(
      (p) => p.name === "Queues point waiting",
    );
    expect(row).toBeDefined();
    expect(row!.operator).toEqual({ id: operatorId, name: "Queues network" });
    expect(row!.city).toBe("Košice");
    expect(row!.submittedAt).not.toBeNull();
  });
});

describe("readContentQueue", () => {
  it("на модерации виден отправленный материал, черновик — нет", async () => {
    const waiting = await readContentQueue("REVIEW");
    const titles = waiting.map((c) => c.title);
    expect(titles).toContain("Queues content waiting");
    expect(titles).not.toContain("Queues content draft");
  });

  it("материал несёт свою сеть — решение принимают не по безымянному тексту", async () => {
    const row = (await readContentQueue("REVIEW")).find(
      (c) => c.title === "Queues content waiting",
    );
    expect(row!.operator).toEqual({ id: operatorId, name: "Queues network" });
  });
});

describe("readListingQueue", () => {
  it("заявка на листинг приходит со своей компанией и её KYB", async () => {
    const row = (await readListingQueue("SUBMITTED")).find(
      (a) => a.company.legalName === COMPANY,
    );
    expect(row).toBeDefined();
    expect(row!.company.country).toBe("SK");
    expect(row!.company.kybStatus).toBe("PENDING");
  });
});
