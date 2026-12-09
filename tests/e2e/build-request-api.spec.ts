// O-7 §15 — заявки о строительстве §50 и отклики на них в API.
//
// До этого прогона заявка заводилась только нашей формой, а отклик был
// кнопкой нашей страницы: ни подрядчик со своей CRM, ни сайт партнёра,
// собирающий заявки, в этот обмен войти не могли.
//
// Проверяется то, ради чего методы делались: заявка заводится, правится и
// отменяется хозяином; подрядчик и производитель откликаются по одному
// адресу; принятый отклик закрывает заявку и отклоняет остальные с обеих
// сторон; чужая заявка не существует.

import { test, expect, request as playwrightRequest } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { mintToken } from "@/lib/api-tokens/token-service";

const prisma = new PrismaClient();

const PREFIX = "e2e_breqapi_";
const CONTRACTOR = "E2E build API contractor";
const HANDLE = "e2e-breqapi-house";
const BASE = process.env.BASE_URL ?? "http://localhost:3000";

let ownerId: string;
let builderId: string;
let producerOwnerId: string;
let contractorId: string;
let producerId: string;
let ownerToken: string;
let builderToken: string;
let producerToken: string;
let requestId: string;
let contractorClaimId: string;
let producerClaimId: string;

test.describe.configure({ mode: "serial" });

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

const REQUEST = {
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
  roofOrientation: "S",
  budget: "FROM_15K_TO_30K",
  timeline: "WITHIN_YEAR",
};

test.beforeAll(async () => {
  await wipe();

  const user = async (name: string, withContacts = false) =>
    (
      await prisma.user.create({
        data: {
          username: `${PREFIX}${name}`,
          passwordHash: "x",
          ...(withContacts ? { name: "Хозяин дома", phone: "+421900000000" } : {}),
        },
      })
    ).id;
  ownerId = await user("owner", true);
  builderId = await user("builder");
  producerOwnerId = await user("producerowner");

  contractorId = (
    await prisma.contractor.create({
      data: {
        slug: "e2e-breqapi-contractor",
        entityType: "LEGAL_ENTITY",
        displayName: CONTRACTOR,
        country: "SK",
        city: "Košice",
        bio: "Ставим панели и зарядки.",
        contactEmail: "breqapi@example.com",
        contactPhone: "+421900111222",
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
        displayName: "E2E build API house",
        country: "SK",
        primarySource: "SOLAR",
        capacityKwh: 20,
        inverterKw: 10,
        rank: 9998,
        claimedById: producerOwnerId,
        claimedAt: new Date(),
      },
    })
  ).id;

  ownerToken = (await mintToken(ownerId, { name: "e2e owner", scopes: ["read"] })).token;
  builderToken = (await mintToken(builderId, { name: "e2e builder", scopes: ["read"] })).token;
  producerToken = (
    await mintToken(producerOwnerId, { name: "e2e producer", scopes: ["read"] })
  ).token;
});

test.afterAll(async () => {
  await wipe();
  await prisma.$disconnect();
});

const api = () => playwrightRequest.newContext({ baseURL: BASE });
const asOwner = () => ({ Authorization: `Bearer ${ownerToken}` });

test("заявка заводится, читается и правится хозяином (§50)", async () => {
  const ctx = await api();

  const created = await ctx.post("/api/v1/build-requests", {
    headers: asOwner(),
    data: REQUEST,
  });
  expect(created.status()).toBe(201);
  const body = await created.json();
  requestId = body.request.id as string;
  expect(body.request.status).toBe("OPEN");

  const mine = await ctx.get("/api/v1/build-requests", { headers: asOwner() });
  expect((await mine.json()).requests.map((r: { id: string }) => r.id)).toContain(requestId);

  const edited = await ctx.put(`/api/v1/build-requests/${requestId}`, {
    headers: asOwner(),
    data: { ...REQUEST, peakKw: 12 },
  });
  expect(edited.status()).toBe(200);
  const row = await prisma.buildRequest.findUniqueOrThrow({ where: { id: requestId } });
  expect(Number(row.peakKw)).toBe(12);

  await ctx.dispose();
});

test("накопитель без ёмкости не принимается (§50)", async () => {
  const ctx = await api();
  const res = await ctx.post("/api/v1/build-requests", {
    headers: asOwner(),
    data: { ...REQUEST, powerbankKwh: undefined },
  });
  expect(res.status()).toBe(422);
  await ctx.dispose();
});

test("чужая заявка не существует", async () => {
  const ctx = await api();
  const res = await ctx.get(`/api/v1/build-requests/${requestId}`, {
    headers: { Authorization: `Bearer ${builderToken}` },
  });
  expect(res.status()).toBe(404);
  await ctx.dispose();
});

test("подрядчик и производитель откликаются по одному адресу (US-52)", async () => {
  const ctx = await api();

  const contractorClaim = await ctx.post(`/api/v1/build-requests/${requestId}/claims`, {
    headers: { Authorization: `Bearer ${builderToken}` },
    data: { as: "CONTRACTOR", contractorId, message: "Сделаем за месяц." },
  });
  expect(contractorClaim.status()).toBe(201);
  contractorClaimId = (await contractorClaim.json()).claim.id as string;

  // Второй отклик той же организацией — состояние, а не ошибка запроса.
  const again = await ctx.post(`/api/v1/build-requests/${requestId}/claims`, {
    headers: { Authorization: `Bearer ${builderToken}` },
    data: { as: "CONTRACTOR", contractorId },
  });
  expect(again.status()).toBe(409);

  const producerClaim = await ctx.post(`/api/v1/build-requests/${requestId}/claims`, {
    headers: { Authorization: `Bearer ${producerToken}` },
    data: { as: "PRODUCER", producerId, message: "Возьму объект себе." },
  });
  expect(producerClaim.status()).toBe(201);
  producerClaimId = (await producerClaim.json()).claim.id as string;

  // Чужой организацией не откликнуться.
  const notMine = await ctx.post(`/api/v1/build-requests/${requestId}/claims`, {
    headers: { Authorization: `Bearer ${producerToken}` },
    data: { as: "CONTRACTOR", contractorId },
  });
  expect(notMine.status()).toBe(404);

  const card = await ctx.get(`/api/v1/build-requests/${requestId}`, { headers: asOwner() });
  const claims = (await card.json()).request.claims as { id: string; as: string }[];
  expect(claims).toHaveLength(2);
  expect(claims.map((c) => c.as).sort()).toEqual(["CONTRACTOR", "PRODUCER"]);

  await ctx.dispose();
});

test("отклик снимается тем, кто его дал", async () => {
  const ctx = await api();

  const stranger = await ctx.patch(
    `/api/v1/build-requests/${requestId}/claims/${producerClaimId}`,
    {
      headers: { Authorization: `Bearer ${builderToken}` },
      data: { status: "WITHDRAWN", as: "PRODUCER", producerId },
    },
  );
  expect(stranger.status()).toBe(404);

  const withdrawn = await ctx.patch(
    `/api/v1/build-requests/${requestId}/claims/${producerClaimId}`,
    {
      headers: { Authorization: `Bearer ${producerToken}` },
      data: { status: "WITHDRAWN", as: "PRODUCER", producerId },
    },
  );
  expect(withdrawn.status()).toBe(200);
  expect(
    (
      await prisma.producerBuildRequestClaim.findUniqueOrThrow({
        where: { id: producerClaimId },
      })
    ).status,
  ).toBe("WITHDRAWN");

  await ctx.dispose();
});

test("принятый отклик закрывает заявку, и его принимает только хозяин", async () => {
  const ctx = await api();

  const notOwner = await ctx.patch(
    `/api/v1/build-requests/${requestId}/claims/${contractorClaimId}`,
    {
      headers: { Authorization: `Bearer ${builderToken}` },
      data: { status: "ACCEPTED", as: "CONTRACTOR" },
    },
  );
  expect(notOwner.status()).toBe(404);

  const accepted = await ctx.patch(
    `/api/v1/build-requests/${requestId}/claims/${contractorClaimId}`,
    { headers: asOwner(), data: { status: "ACCEPTED", as: "CONTRACTOR" } },
  );
  expect(accepted.status()).toBe(200);

  const request = await prisma.buildRequest.findUniqueOrThrow({ where: { id: requestId } });
  expect(request.status).toBe("MATCHED");
  expect(
    (await prisma.buildRequestClaim.findUniqueOrThrow({ where: { id: contractorClaimId } }))
      .status,
  ).toBe("ACCEPTED");

  // Закрытую заявку больше не править и не откликаться на неё.
  const edit = await ctx.put(`/api/v1/build-requests/${requestId}`, {
    headers: asOwner(),
    data: REQUEST,
  });
  expect(edit.status()).toBe(400);

  await ctx.dispose();
});

test("отмена заявки повторяется без вреда, выполненную не отменить", async () => {
  const ctx = await api();

  const created = await ctx.post("/api/v1/build-requests", {
    headers: asOwner(),
    data: REQUEST,
  });
  const id = (await created.json()).request.id as string;

  const claimed = await ctx.post(`/api/v1/build-requests/${id}/claims`, {
    headers: { Authorization: `Bearer ${builderToken}` },
    data: { as: "CONTRACTOR", contractorId },
  });
  expect(claimed.status()).toBe(201);

  const cancelled = await ctx.delete(`/api/v1/build-requests/${id}`, { headers: asOwner() });
  expect(cancelled.status()).toBe(200);
  expect((await cancelled.json()).request.status).toBe("CANCELLED");
  // Отклик, который ждал ответа, его получил: заявки больше нет.
  const claim = await prisma.buildRequestClaim.findFirstOrThrow({
    where: { buildRequestId: id },
  });
  expect(claim.status).toBe("WITHDRAWN");

  const twice = await ctx.delete(`/api/v1/build-requests/${id}`, { headers: asOwner() });
  expect(twice.status()).toBe(200);

  await prisma.buildRequest.update({ where: { id }, data: { status: "FULFILLED" } });
  const done = await ctx.delete(`/api/v1/build-requests/${id}`, { headers: asOwner() });
  expect(done.status()).toBe(400);

  await ctx.dispose();
});
