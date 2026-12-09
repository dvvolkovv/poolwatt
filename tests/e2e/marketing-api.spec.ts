// O-7 §15 — акции §42 и материалы §41 в API, а не только серверным действием.
//
// До этого прогона акцию заводила и запускала только наша страница, а что
// случилось с поданным баннером, сеть узнавала, открыв браузер. Сеть со
// своей CRM не могла ни то, ни другое.
//
// Проверяется: акция рождается черновиком, запускается, пополняется;
// бюджет в деньгах закрыт переключателем §19 и отвечает 503, а не 400;
// материал §41 подаётся на модерацию, правка расписания возвращает его в
// черновик, снятие убирает.

import { test, expect, request as playwrightRequest } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { mintToken } from "@/lib/api-tokens/token-service";
import { enableTwoFactor } from "./two-factor";

const prisma = new PrismaClient();

const PREFIX = "e2e_mktapi_";
const SLUG = "e2e-mktapi-network";
const OTHER_SLUG = "e2e-mktapi-other";
const ZONE = "E2EMKTAPI";
const BASE = process.env.BASE_URL ?? "http://localhost:3000";

let ownerId: string;
let operatorId: string;
let otherOperatorId: string;
let pointId: string;
let zoneId: string;
let staffToken: string;
let readToken: string;
let otherStaffToken: string;

let campaignId: string;
let contentId: string;

test.describe.configure({ mode: "serial" });

async function wipe() {
  const slugs = [SLUG, OTHER_SLUG];
  await prisma.contentEvent.deleteMany({
    where: { content: { operator: { slug: { in: slugs } } } },
  });
  await prisma.marketingAsset.deleteMany({
    where: { content: { operator: { slug: { in: slugs } } } },
  });
  await prisma.marketingContent.deleteMany({
    where: { operator: { slug: { in: slugs } } },
  });
  await prisma.promoGrant.deleteMany({
    where: { campaign: { operator: { slug: { in: slugs } } } },
  });
  await prisma.campaign.deleteMany({ where: { operator: { slug: { in: slugs } } } });
  await prisma.acceptancePoint.deleteMany({ where: { operator: { slug: { in: slugs } } } });
  await prisma.chargerOperator.deleteMany({ where: { slug: { in: slugs } } });
  await prisma.gridZone.deleteMany({ where: { code: ZONE } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

test.beforeAll(async () => {
  await wipe();

  const user = async (name: string) =>
    (await prisma.user.create({ data: { username: `${PREFIX}${name}`, passwordHash: "x" } })).id;
  ownerId = await user("owner");
  const otherId = await user("other");

  zoneId = (
    await prisma.gridZone.create({
      data: { code: ZONE, country: "SK", name: "E2E marketing API zone", currency: "EUR" },
    })
  ).id;

  const network = async (slug: string, name: string, claimedById: string) =>
    (
      await prisma.chargerOperator.create({
        data: { slug, displayName: name, claimedById, claimedAt: new Date() },
      })
    ).id;
  operatorId = await network(SLUG, "E2E marketing API", ownerId);
  otherOperatorId = await network(OTHER_SLUG, "E2E marketing API other", otherId);

  pointId = (
    await prisma.acceptancePoint.create({
      data: {
        operatorId,
        type: "CHARGING_STATION",
        name: "E2E marketing API point",
        status: "PUBLISHED",
        country: "SK",
        city: "Bratislava",
        latitude: 48.15,
        longitude: 17.1,
        paymentMethods: ["TOKEN"],
      },
    })
  ).id;

  await enableTwoFactor(ownerId, "mktapi-owner");
  await enableTwoFactor(otherId, "mktapi-other");

  staffToken = (await mintToken(ownerId, { name: "e2e crm", scopes: ["read", "staff"] })).token;
  readToken = (await mintToken(ownerId, { name: "e2e crm read", scopes: ["read"] })).token;
  otherStaffToken = (
    await mintToken(otherId, { name: "e2e other crm", scopes: ["read", "staff"] })
  ).token;
});

test.afterAll(async () => {
  await wipe();
  await prisma.$disconnect();
});

const api = () => playwrightRequest.newContext({ baseURL: BASE });
const asStaff = () => ({ Authorization: `Bearer ${staffToken}` });

const campaignBody = (over: Record<string, unknown> = {}) => ({
  operatorId,
  name: "E2E API campaign",
  trigger: "FIRST_CHARGE",
  giftKwh: 5,
  validityDays: 30,
  budgetKwh: 100,
  zoneId,
  scopePointIds: [pointId],
  ...over,
});

test("акция рождается черновиком и запускается отдельным запросом (§42)", async () => {
  const ctx = await api();

  const created = await ctx.post("/api/v1/campaigns", {
    headers: asStaff(),
    data: campaignBody(),
  });
  expect(created.status()).toBe(201);
  const body = await created.json();
  campaignId = body.campaign.id as string;
  // Опечатка в бюджете не должна начать раздавать подарки сразу.
  expect(body.campaign.status).toBe("DRAFT");

  const started = await ctx.patch(`/api/v1/campaigns/${campaignId}`, {
    headers: asStaff(),
    data: { status: "ACTIVE" },
  });
  expect(started.status()).toBe(200);
  expect((await started.json()).campaign.status).toBe("ACTIVE");

  await ctx.dispose();
});

test("бюджет пополняется, расход виден в списке (§42, §44)", async () => {
  const ctx = await api();

  const topped = await ctx.patch(`/api/v1/campaigns/${campaignId}`, {
    headers: asStaff(),
    data: { budgetKwh: 250 },
  });
  expect(topped.status()).toBe(200);
  expect((await topped.json()).campaign.budgetKwh).toBe(250);

  const list = await ctx.get(`/api/v1/campaigns?operatorId=${operatorId}`, {
    headers: asStaff(),
  });
  expect(list.status()).toBe(200);
  const row = (await list.json()).campaigns.find((c: { id: string }) => c.id === campaignId);
  expect(row).toMatchObject({ budgetKwh: 250, issuedKwh: 0, grantCount: 0, status: "ACTIVE" });

  await ctx.dispose();
});

test("бюджет в деньгах закрыт переключателем §19 — это 503, а не 400", async () => {
  const ctx = await api();
  const res = await ctx.post("/api/v1/campaigns", {
    headers: asStaff(),
    data: campaignBody({ name: "E2E API fiat campaign", fundingSource: "FIAT" }),
  });
  expect(res.status()).toBe(503);
  expect(await prisma.campaign.count({ where: { operatorId, fundingSource: "FIAT" } })).toBe(0);
  await ctx.dispose();
});

test("пустая правка акции — 400, а не молчаливое «ок»", async () => {
  const ctx = await api();
  const res = await ctx.patch(`/api/v1/campaigns/${campaignId}`, {
    headers: asStaff(),
    data: {},
  });
  expect(res.status()).toBe(400);
  await ctx.dispose();
});

test("токену без права staff акции не отдают, чужой сети — тоже", async () => {
  const ctx = await api();

  const noScope = await ctx.get(`/api/v1/campaigns?operatorId=${operatorId}`, {
    headers: { Authorization: `Bearer ${readToken}` },
  });
  expect(noScope.status()).toBe(401);

  const stranger = await ctx.get(`/api/v1/campaigns?operatorId=${operatorId}`, {
    headers: { Authorization: `Bearer ${otherStaffToken}` },
  });
  expect(stranger.status()).toBe(404);

  const patched = await ctx.patch(`/api/v1/campaigns/${campaignId}`, {
    headers: { Authorization: `Bearer ${otherStaffToken}` },
    data: { status: "ENDED" },
  });
  expect(patched.status()).toBe(404);
  const still = await prisma.campaign.findUniqueOrThrow({ where: { id: campaignId } });
  expect(still.status).toBe("ACTIVE");

  await ctx.dispose();
});

test("материал §41 подаётся на модерацию и виден в списке сети", async () => {
  const ctx = await api();

  const created = await ctx.post(`/api/v1/partners/${operatorId}/content`, {
    headers: asStaff(),
    multipart: {
      content: JSON.stringify({
        type: "NEWS",
        title: "E2E API news",
        body: "Сеть подала новость из своей системы.",
        placements: ["FULL_CARD"],
        pointIds: [pointId],
      }),
    },
  });
  expect(created.status()).toBe(201);
  const createdBody = await created.json();
  contentId = createdBody.content.id as string;
  expect(createdBody.content.status).toBe("DRAFT");

  const submitted = await ctx.post(`/api/v1/marketing/content/${contentId}/submit`, {
    headers: asStaff(),
  });
  expect(submitted.status()).toBe(200);
  expect((await submitted.json()).content.status).toBe("REVIEW");

  const list = await ctx.get(`/api/v1/partners/${operatorId}/content`, { headers: asStaff() });
  expect(list.status()).toBe(200);
  const row = (await list.json()).content.find((c: { id: string }) => c.id === contentId);
  expect(row).toMatchObject({ status: "REVIEW", title: "E2E API news" });

  await ctx.dispose();
});

test("правка расписания возвращает материал в черновик (§41)", async () => {
  const ctx = await api();

  const res = await ctx.patch(`/api/v1/marketing/content/${contentId}`, {
    headers: asStaff(),
    data: { weekdays: [1, 2, 3], hourFrom: 8, hourTo: 20 },
  });
  expect(res.status()).toBe(200);
  const body = await res.json();
  // Одобряли другой текст и другое расписание — решение модерации снимается.
  expect(body.content.status).toBe("DRAFT");
  expect(body.content.weekdays).toEqual([1, 2, 3]);

  const broken = await ctx.patch(`/api/v1/marketing/content/${contentId}`, {
    headers: asStaff(),
    data: { hourFrom: 8 },
  });
  expect(broken.status()).toBe(400);

  await ctx.dispose();
});

test("материал снимается, чужой — не тронуть", async () => {
  const ctx = await api();

  const stranger = await ctx.delete(`/api/v1/marketing/content/${contentId}`, {
    headers: { Authorization: `Bearer ${otherStaffToken}` },
  });
  expect(stranger.status()).toBe(404);
  expect(await prisma.marketingContent.count({ where: { id: contentId } })).toBe(1);

  const removed = await ctx.delete(`/api/v1/marketing/content/${contentId}`, {
    headers: asStaff(),
  });
  expect(removed.status()).toBe(200);
  expect(await prisma.marketingContent.count({ where: { id: contentId } })).toBe(0);

  await ctx.dispose();
});

test("материалы чужой сети не существуют", async () => {
  const ctx = await api();
  const res = await ctx.get(`/api/v1/partners/${otherOperatorId}/content`, {
    headers: asStaff(),
  });
  expect(res.status()).toBe(404);
  await ctx.dispose();
});
