// O-7 §15 — остатки кабинета в API: избранное, промокод §42 и заявка на
// владение объектом §12/§28.
//
// Это последние три области, которые были только кнопками наших страниц.
// Проверяется: звезда ставится и снимается, промокод действует один раз,
// а объект заявляется только тем, кто доказал владение письмом в домене его
// сайта.

import { test, expect, request as playwrightRequest } from "@playwright/test";
import { Prisma } from "@prisma/client";
import { mintToken } from "@/lib/api-tokens/token-service";
import { E2E_BASE_URL, NO_PASSWORD_HASH, e2ePrisma } from "./env";

const prisma = e2ePrisma();

const PREFIX = "e2e_extrasapi_";
const HANDLE = "e2e-extrasapi-house";
const SLUG = "e2e-extrasapi-net";
const ZONE = "E2EEXTRAS";
const CODE = "E2EEXTRAS10";
// Избранное фазы 1 живёт по каталогу `src/lib/producers.ts`, а не по базе:
// ник объекта — его ключ.
const MOCK_HANDLE = "jinko-solar-haining";
const BASE = E2E_BASE_URL;

let userId: string;
let strangerId: string;
let token: string;
let strangerToken: string;
let producerId: string;
let operatorId: string;
let zoneId: string;

test.describe.configure({ mode: "serial" });

async function wipe() {
  await prisma.claimToken.deleteMany({
    where: { user: { username: { startsWith: PREFIX } } },
  });
  await prisma.watchlist.deleteMany({
    where: { user: { username: { startsWith: PREFIX } } },
  });
  await prisma.promoGrant.deleteMany({ where: { campaign: { operator: { slug: SLUG } } } });
  await prisma.campaign.deleteMany({ where: { operator: { slug: SLUG } } });
  await prisma.acceptancePoint.deleteMany({ where: { operator: { slug: SLUG } } });
  await prisma.chargerOperator.deleteMany({ where: { slug: SLUG } });
  await prisma.producerProfile.deleteMany({ where: { producer: { handle: HANDLE } } });
  await prisma.producer.deleteMany({ where: { handle: HANDLE } });
  await prisma.wallet.deleteMany({ where: { zone: { code: ZONE } } });
  await prisma.gridZone.deleteMany({ where: { code: ZONE } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

test.beforeAll(async () => {
  await wipe();

  const user = async (name: string) =>
    (await prisma.user.create({ data: { username: `${PREFIX}${name}`, passwordHash: NO_PASSWORD_HASH } })).id;
  userId = await user("driver");
  strangerId = await user("stranger");
  token = (await mintToken(userId, { name: "e2e driver", scopes: ["read"] })).token;
  strangerToken = (
    await mintToken(strangerId, { name: "e2e stranger", scopes: ["read"] })
  ).token;

  zoneId = (
    await prisma.gridZone.create({
      data: { code: ZONE, country: "SK", name: "E2E extras zone", currency: "EUR" },
    })
  ).id;

  producerId = (
    await prisma.producer.create({
      data: {
        slug: HANDLE,
        handle: HANDLE,
        displayName: "E2E extras house",
        country: "SK",
        primarySource: "SOLAR",
        capacityKwh: new Prisma.Decimal(20),
        inverterKw: new Prisma.Decimal(10),
        rank: 9997,
        profile: { create: { website: "https://extrashouse.example" } },
      },
    })
  ).id;

  operatorId = (
    await prisma.chargerOperator.create({
      data: { slug: SLUG, displayName: "E2E extras network" },
    })
  ).id;

  // §42 — живая акция с промокодом, которую можно предъявить.
  await prisma.campaign.create({
    data: {
      operatorId,
      zoneId,
      name: "E2E extras promo",
      trigger: "PROMO_CODE",
      promoCode: CODE,
      status: "ACTIVE",
      giftKwh: new Prisma.Decimal(10),
      budgetKwh: new Prisma.Decimal(1000),
      validityDays: 30,
      oncePerClient: true,
      fundingSource: "TOKENS",
    },
  });
});

test.afterAll(async () => {
  await wipe();
  await prisma.$disconnect();
});

const api = () => playwrightRequest.newContext({ baseURL: BASE });
const asDriver = () => ({ Authorization: `Bearer ${token}` });

test("звезда ставится и снимается по токену", async () => {
  const ctx = await api();

  const starred = await ctx.put(`/api/v1/me/favorites/producer/${MOCK_HANDLE}`, {
    headers: asDriver(),
  });
  expect(starred.status()).toBe(200);

  // Повтор ничего не ломает: клиент говорит, чего хочет, а не переключает.
  const again = await ctx.put(`/api/v1/me/favorites/producer/${MOCK_HANDLE}`, {
    headers: asDriver(),
  });
  expect(again.status()).toBe(200);

  const list = await ctx.get("/api/v1/me/favorites", { headers: asDriver() });
  expect(list.status()).toBe(200);
  expect((await list.json()).producers.map((p: { handle: string }) => p.handle)).toContain(
    MOCK_HANDLE,
  );

  // Объекта, которого нет в каталоге, нельзя пометить — это 404.
  const nowhere = await ctx.put("/api/v1/me/favorites/producer/no-such-handle", {
    headers: asDriver(),
  });
  expect(nowhere.status()).toBe(404);

  const wrongKind = await ctx.put(`/api/v1/me/favorites/zone/${zoneId}`, {
    headers: asDriver(),
  });
  expect(wrongKind.status()).toBe(400);

  const removed = await ctx.delete(`/api/v1/me/favorites/producer/${MOCK_HANDLE}`, {
    headers: asDriver(),
  });
  expect(removed.status()).toBe(200);
  const after = await ctx.get("/api/v1/me/favorites", { headers: asDriver() });
  expect((await after.json()).producers).toEqual([]);

  // Чужое избранное — своё: список у каждого свой.
  const stranger = await ctx.get("/api/v1/me/favorites", {
    headers: { Authorization: `Bearer ${strangerToken}` },
  });
  expect((await stranger.json()).producers).toEqual([]);

  await ctx.dispose();
});

test("промокод §42 действует один раз на человека", async () => {
  const ctx = await api();

  const redeemed = await ctx.post("/api/v1/wallets/me/gifts/redeem", {
    headers: asDriver(),
    data: { code: CODE },
  });
  expect(redeemed.status()).toBe(201);
  expect((await redeemed.json()).gift.network).toBe("E2E extras network");

  const again = await ctx.post("/api/v1/wallets/me/gifts/redeem", {
    headers: asDriver(),
    data: { code: CODE },
  });
  expect(again.status()).toBe(409);

  const nonsense = await ctx.post("/api/v1/wallets/me/gifts/redeem", {
    headers: asDriver(),
    data: { code: "NOSUCHCODE" },
  });
  expect(nonsense.status()).toBe(409);

  const gifts = await ctx.get("/api/v1/wallets/me/gifts", { headers: asDriver() });
  expect((await gifts.json()).gifts.length).toBeGreaterThanOrEqual(1);

  await ctx.dispose();
});

test("объект заявляется только с почтой в домене его сайта (§12)", async () => {
  const ctx = await api();

  const foreign = await ctx.post("/api/v1/claims", {
    headers: asDriver(),
    data: {
      entityType: "PRODUCER",
      entityId: producerId,
      email: "driver@gmail.example",
      locale: "ru",
    },
  });
  expect(foreign.status()).toBe(400);

  const asked = await ctx.post("/api/v1/claims", {
    headers: asDriver(),
    data: {
      entityType: "PRODUCER",
      entityId: producerId,
      email: "owner@extrashouse.example",
      locale: "ru",
    },
  });
  expect(asked.status()).toBe(202);
  // Код в ответе не приходит: он уходит письмом, в этом весь смысл.
  expect((await asked.json()).code).toBeUndefined();

  const issued = await prisma.claimToken.findFirstOrThrow({ where: { userId } });

  const wrongCode = await ctx.post("/api/v1/claims/verify", {
    headers: asDriver(),
    data: { entityType: "PRODUCER", entityId: producerId, code: "000000" },
  });
  expect([400, 422]).toContain(wrongCode.status());

  const stranger = await ctx.post("/api/v1/claims/verify", {
    headers: { Authorization: `Bearer ${strangerToken}` },
    data: { entityType: "PRODUCER", entityId: producerId, code: issued.token },
  });
  // Код выписан не ему.
  expect(stranger.status()).toBe(400);

  const claimed = await ctx.post("/api/v1/claims/verify", {
    headers: asDriver(),
    data: { entityType: "PRODUCER", entityId: producerId, code: issued.token },
  });
  expect(claimed.status()).toBe(200);
  expect(
    (await prisma.producer.findUniqueOrThrow({ where: { id: producerId } })).claimedById,
  ).toBe(userId);

  // Заявленный объект второй раз не заявить.
  const taken = await ctx.post("/api/v1/claims", {
    headers: { Authorization: `Bearer ${strangerToken}` },
    data: {
      entityType: "PRODUCER",
      entityId: producerId,
      email: "owner@extrashouse.example",
      locale: "ru",
    },
  });
  expect(taken.status()).toBe(409);

  await ctx.dispose();
});
