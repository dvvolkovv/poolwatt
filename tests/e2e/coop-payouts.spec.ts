// §21 — выплата доли члену кооператива: страница председателя и методы `/v1`.
//
// До 2026-12-11 выплатить долю было нельзя никак: расклад считала функция,
// которую не звал ни один экран, и `paidAt` не ставил никто. Здесь проверяется
// именно это — деньги дошли, дошли один раз, и исполнителя видно.

import { test, expect, request as playwrightRequest } from "@playwright/test";

import bcrypt from "bcryptjs";
import { mintToken } from "@/lib/api-tokens/token-service";
import { signInWithPassword } from "./login";
import { E2E_BASE_URL, FIXTURE_PASSWORD, NO_PASSWORD_HASH, e2ePrisma } from "./env";

const prisma = e2ePrisma();

const PREFIX = "e2e_cooppay_";
const ZONE = "E2ECOOPPAY";
const BASE = E2E_BASE_URL;
const CHAIR = { username: `${PREFIX}chair`, password: FIXTURE_PASSWORD };

let zoneId: string;
let coopId: string;
let chairUserId: string;
let memberUserId: string;
let chairToken: string;
let memberToken: string;

test.describe.configure({ mode: "serial" });

async function wipe() {
  await prisma.coopPayoutAllocation.deleteMany({
    where: { payout: { coop: { name: { startsWith: PREFIX } } } },
  });
  await prisma.coopPayout.deleteMany({ where: { coop: { name: { startsWith: PREFIX } } } });
  await prisma.coopMember.deleteMany({ where: { coop: { name: { startsWith: PREFIX } } } });
  await prisma.cooperative.deleteMany({ where: { name: { startsWith: PREFIX } } });
  await prisma.company.deleteMany({ where: { regNumber: { startsWith: PREFIX } } });
  await prisma.wallet.deleteMany({ where: { zone: { code: ZONE } } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
  await prisma.gridZone.deleteMany({ where: { code: ZONE } });
}

/** Касса кооператива — кошелёк владельца компании в зоне кооператива. */
async function fundTreasury(amount: number) {
  await prisma.wallet.upsert({
    where: { ownerUserId_zoneId: { ownerUserId: chairUserId, zoneId } },
    update: { fiatBalance: amount.toFixed(2) },
    create: {
      ownerUserId: chairUserId,
      zoneId,
      currency: "EUR",
      fiatBalance: amount.toFixed(2),
    },
  });
}

async function fiatOf(userId: string): Promise<number> {
  const wallet = await prisma.wallet.findUnique({
    where: { ownerUserId_zoneId: { ownerUserId: userId, zoneId } },
  });
  return wallet ? Number(wallet.fiatBalance) : 0;
}

test.beforeAll(async () => {
  await wipe();

  zoneId = (
    await prisma.gridZone.create({
      data: { code: ZONE, country: "SK", name: "E2E coop payout zone", currency: "EUR" },
    })
  ).id;

  const hash = await bcrypt.hash(CHAIR.password, 10);
  chairUserId = (
    await prisma.user.create({ data: { username: CHAIR.username, passwordHash: hash } })
  ).id;
  memberUserId = (
    await prisma.user.create({ data: { username: `${PREFIX}member`, passwordHash: NO_PASSWORD_HASH } })
  ).id;

  const companyId = (
    await prisma.company.create({
      data: {
        legalName: `${PREFIX}company`,
        country: "SK",
        regNumber: `${PREFIX}reg`,
        type: "COOPERATIVE",
        kybStatus: "APPROVED",
        ownerUserId: chairUserId,
      },
    })
  ).id;
  coopId = (
    await prisma.cooperative.create({ data: { companyId, zoneId, name: `${PREFIX}coop` } })
  ).id;

  await prisma.coopMember.createMany({
    data: [
      { coopId, userId: chairUserId, shares: 70, status: "ACTIVE", kycVerifiedAt: new Date() },
      { coopId, userId: memberUserId, shares: 30, status: "ACTIVE", kycVerifiedAt: new Date() },
    ],
  });

  chairToken = (await mintToken(chairUserId, { name: "e2e chair", scopes: ["coop"] })).token;
  memberToken = (await mintToken(memberUserId, { name: "e2e member", scopes: ["coop"] })).token;
});

test.afterAll(async () => {
  await wipe();
  await prisma.$disconnect();
});

const api = () => playwrightRequest.newContext({ baseURL: BASE });
const asChair = () => ({ Authorization: `Bearer ${chairToken}` });
const asMember = () => ({ Authorization: `Bearer ${memberToken}` });

const period = (month: number) => ({
  periodStart: new Date(Date.UTC(2026, month, 1)).toISOString(),
  periodEnd: new Date(Date.UTC(2026, month + 1, 1)).toISOString(),
});

test("расклад виден до выплаты, и он не двигает денег", async () => {
  const ctx = await api();
  await fundTreasury(1000);

  const preview = await ctx.get(`/api/v1/coop/${coopId}/payouts?preview=100`, {
    headers: asChair(),
  });
  expect(preview.status()).toBe(200);
  const body = await preview.json();
  expect(body.preview.totalShares).toBe(100);
  expect(body.preview.treasuryAvailable).toBe(1000);
  expect(body.preview.shortfall).toBe(0);
  expect(body.preview.rows.map((r: { amount: number }) => r.amount).sort((a: number, b: number) => b - a)).toEqual([70, 30]);
  expect(await fiatOf(memberUserId)).toBe(0);

  const refused = await ctx.get(`/api/v1/coop/${coopId}/payouts?preview=100`, {
    headers: asMember(),
  });
  expect(refused.status()).toBe(404);

  await ctx.dispose();
});

test("выплата уходит один раз: ключ обязателен, повтор отдаёт тот же ответ", async () => {
  const ctx = await api();
  await fundTreasury(1000);

  const noKey = await ctx.post(`/api/v1/coop/${coopId}/payouts`, {
    headers: asChair(),
    data: { ...period(0), amount: 100 },
  });
  expect(noKey.status()).toBe(400);

  const headers = { ...asChair(), "Idempotency-Key": `${PREFIX}jan` };
  const first = await ctx.post(`/api/v1/coop/${coopId}/payouts`, {
    headers,
    data: { ...period(0), amount: 100 },
  });
  expect(first.status()).toBe(201);
  const payout = (await first.json()).payout;
  expect(payout.status).toBe("SETTLED");
  expect(payout.rail).toBe("INTERNAL");
  expect(payout.allocations.every((a: { reference: string }) => /^[0-9a-f]{64}$/.test(a.reference))).toBe(true);
  expect(await fiatOf(memberUserId)).toBe(30);

  const again = await ctx.post(`/api/v1/coop/${coopId}/payouts`, {
    headers,
    data: { ...period(0), amount: 100 },
  });
  expect(again.headers()["idempotency-replayed"]).toBe("true");
  expect((await again.json()).payout.id).toBe(payout.id);
  expect(await fiatOf(memberUserId)).toBe(30);

  // Тот же период другим ключом — отказ: период закрывают один раз.
  const twice = await ctx.post(`/api/v1/coop/${coopId}/payouts`, {
    headers: { ...asChair(), "Idempotency-Key": `${PREFIX}jan-2` },
    data: { ...period(0), amount: 50 },
  });
  expect(twice.status()).toBe(400);
  expect(await fiatOf(memberUserId)).toBe(30);

  await ctx.dispose();
});

test("член не выплачивает, и касса без денег не выплачивает", async () => {
  const ctx = await api();

  const refused = await ctx.post(`/api/v1/coop/${coopId}/payouts`, {
    headers: { ...asMember(), "Idempotency-Key": `${PREFIX}feb-member` },
    data: { ...period(1), amount: 10 },
  });
  expect(refused.status()).toBe(404);

  await fundTreasury(5);
  const short = await ctx.post(`/api/v1/coop/${coopId}/payouts`, {
    headers: { ...asChair(), "Idempotency-Key": `${PREFIX}feb-short` },
    data: { ...period(1), amount: 100 },
  });
  expect(short.status()).toBe(400);
  expect(await prisma.coopPayout.count({ where: { coopId, periodStart: new Date(Date.UTC(2026, 1, 1)) } })).toBe(0);

  await ctx.dispose();
});

test("смарт-контракт закрыт гейтом и отвечает 503, ничего не двигая", async () => {
  const ctx = await api();
  await fundTreasury(1000);

  const closed = await ctx.post(`/api/v1/coop/${coopId}/payouts`, {
    headers: { ...asChair(), "Idempotency-Key": `${PREFIX}mar-contract` },
    data: { ...period(2), amount: 100, rail: "CONTRACT" },
  });
  expect(closed.status()).toBe(503);
  expect(await prisma.coopPayout.count({ where: { coopId, periodStart: new Date(Date.UTC(2026, 2, 1)) } })).toBe(0);

  await ctx.dispose();
});

test("расклад без исполнения доплачивается методом settle", async () => {
  const ctx = await api();
  await fundTreasury(1000);
  const before = await fiatOf(memberUserId);

  const calculated = await ctx.post(`/api/v1/coop/${coopId}/payouts`, {
    headers: { ...asChair(), "Idempotency-Key": `${PREFIX}apr` },
    data: { ...period(3), amount: 200, settle: false },
  });
  expect(calculated.status()).toBe(201);
  const payoutId = (await calculated.json()).payout.id;
  expect(await fiatOf(memberUserId)).toBe(before);

  const settled = await ctx.post(`/api/v1/coop/${coopId}/payouts/${payoutId}/settle`, {
    headers: { ...asChair(), "Idempotency-Key": `${PREFIX}apr-settle` },
  });
  expect(settled.status()).toBe(200);
  expect((await settled.json()).payout.status).toBe("SETTLED");
  expect(await fiatOf(memberUserId)).toBeCloseTo(before + 60, 2);

  await ctx.dispose();
});

test("председатель проводит выплату со своей страницы, член видит исполнителя", async ({
  page,
}) => {
  await fundTreasury(1000);
  await signInWithPassword(page, CHAIR);

  // Со страницы кооператива есть дверь на страницу председателя — и она
  // появилась только у председателя.
  await page.goto(`/en/me/coop/${coopId}`);
  await page.getByTestId("coop-chair-link").click();
  await page.waitForURL(new RegExp(`/me/coop/${coopId}/chair`));

  await expect(page.getByTestId("chair-treasury")).toContainText("1000.00");
  // Гейт контракта закрыт — страница говорит об этом честно.
  await expect(page.getByTestId("chair-contract-note")).toBeVisible();

  await page.getByTestId("payout-month").fill("2026-06");
  await page.getByTestId("payout-amount").fill("300");
  await page.getByTestId("payout-preview").click();
  const rows = page.getByTestId("payout-preview-rows");
  await expect(rows).toContainText("210.00");
  await expect(rows).toContainText("90.00");

  await page.getByTestId("payout-submit").click();
  await expect(page.getByTestId("payout-done")).toBeVisible();
  await expect(page.getByTestId("chair-payout-list")).toContainText("Poolwatt wallet");
  await expect(page.getByTestId("chair-payout-list")).toContainText("paid");

  expect(await fiatOf(memberUserId)).toBeGreaterThanOrEqual(90);

  // Член кооператива (им же здесь является председатель) видит у своей строки
  // не только «выплачено», но и чем выплачено.
  await page.goto(`/en/me/coop/${coopId}`);
  await expect(page.getByTestId("coop-payouts")).toContainText("Poolwatt wallet");
});
