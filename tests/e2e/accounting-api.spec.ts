// O-7 §15 — бухгалтерия сети §46 в API, а не только серверным действием.
//
// До этого прогона реквизиты, которыми подписан каждый чек сети, правились
// только с нашей страницы, и вернуть ошибочный документ в поддержку можно
// было тоже только из браузера. Бухгалтерия сети, которая ведёт учёт в своей
// системе, не могла ни того, ни другого.
//
// Проверяется: владелец читает и правит реквизиты; бухгалтер §47 читает, но
// не правит; выгрузка месяца требует права `staff`; претензия §46 подаётся
// один раз на документ, второй отбивается как состояние (409).

import { test, expect, request as playwrightRequest } from "@playwright/test";
import { Prisma } from "@prisma/client";
import { mintToken } from "@/lib/api-tokens/token-service";
import { enableTwoFactor } from "./two-factor";
import { E2E_BASE_URL, NO_PASSWORD_HASH, e2ePrisma } from "./env";

const prisma = e2ePrisma();

const PREFIX = "e2e_accapi_";
const SLUG = "e2e-accapi-network";
const ZONE = "E2EACCAPI";
const BASE = E2E_BASE_URL;

let ownerId: string;
let accountantId: string;
let operatorId: string;
let pointId: string;
let zoneId: string;
let receiptId: string;
let staffToken: string;
let readToken: string;
let accountantToken: string;
let month: string;

test.describe.configure({ mode: "serial" });

async function wipe() {
  await prisma.receiptClaim.deleteMany({ where: { operator: { slug: SLUG } } });
  await prisma.receipt.deleteMany({
    where: { payment: { point: { operator: { slug: SLUG } } } },
  });
  await prisma.payment.deleteMany({ where: { point: { operator: { slug: SLUG } } } });
  await prisma.wallet.deleteMany({ where: { zone: { code: ZONE } } });
  await prisma.operatorAccounting.deleteMany({ where: { operator: { slug: SLUG } } });
  await prisma.employee.deleteMany({ where: { operator: { slug: SLUG } } });
  await prisma.staffRole.deleteMany({ where: { operator: { slug: SLUG } } });
  await prisma.acceptancePoint.deleteMany({ where: { operator: { slug: SLUG } } });
  await prisma.chargerOperator.deleteMany({ where: { slug: SLUG } });
  await prisma.gridZone.deleteMany({ where: { code: ZONE } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

test.beforeAll(async () => {
  await wipe();

  const user = async (name: string) =>
    (await prisma.user.create({ data: { username: `${PREFIX}${name}`, passwordHash: NO_PASSWORD_HASH } })).id;
  ownerId = await user("owner");
  accountantId = await user("accountant");

  zoneId = (
    await prisma.gridZone.create({
      data: { code: ZONE, country: "SK", name: "E2E accounting API zone", currency: "EUR" },
    })
  ).id;
  operatorId = (
    await prisma.chargerOperator.create({
      data: {
        slug: SLUG,
        displayName: "E2E accounting API",
        claimedById: ownerId,
        claimedAt: new Date(),
      },
    })
  ).id;
  pointId = (
    await prisma.acceptancePoint.create({
      data: {
        operatorId,
        type: "CHARGING_STATION",
        name: "E2E accounting API point",
        status: "PUBLISHED",
        publishedAt: new Date(),
        country: "SK",
        city: "Košice",
        gridZoneId: zoneId,
      },
    })
  ).id;

  const role = await prisma.staffRole.create({
    data: {
      operatorId,
      name: "ACCOUNTANT",
      permissions: ["points.read", "finance.read"],
      builtIn: true,
    },
  });
  await prisma.employee.create({
    data: { operatorId, userId: accountantId, roleId: role.id, pointIds: [] },
  });

  await enableTwoFactor(ownerId, "accapi-owner");
  await enableTwoFactor(accountantId, "accapi-accountant");

  staffToken = (await mintToken(ownerId, { name: "e2e books", scopes: ["read", "staff"] })).token;
  readToken = (await mintToken(ownerId, { name: "e2e books read", scopes: ["read"] })).token;
  accountantToken = (
    await mintToken(accountantId, { name: "e2e accountant", scopes: ["read", "staff"] })
  ).token;

  // Зарядка этого месяца с выписанным чеком — его и вернём в поддержку.
  const now = new Date();
  const at = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 2, 10, 0, 0));
  month = `${at.getUTCFullYear()}-${String(at.getUTCMonth() + 1).padStart(2, "0")}`;

  const wallet = await prisma.wallet.create({ data: { ownerUserId: ownerId, zoneId } });
  const payment = await prisma.payment.create({
    data: {
      walletId: wallet.id,
      zoneId,
      pointId,
      startedAt: at,
      endedAt: at,
      requestedKwh: new Prisma.Decimal(12),
      kwhFromBalance: new Prisma.Decimal(12),
      amountFiat: new Prisma.Decimal(4.8),
      status: "CAPTURED",
      capturedAt: at,
    },
  });
  receiptId = (
    await prisma.receipt.create({
      data: {
        number: `PW-E2EACC-${Date.now().toString().slice(-6)}`,
        verifyCode: Array.from(
          { length: 32 },
          () => "0123456789abcdef"[Math.floor(Math.random() * 16)],
        ).join(""),
        paymentId: payment.id,
        burnedTokenIds: [],
        totalKwh: new Prisma.Decimal(12),
        totalFiat: new Prisma.Decimal(4.8),
        currency: "EUR",
        issuedAt: at,
        breakdown: { kind: "charge", kwhFromBalance: 12 } as Prisma.InputJsonValue,
      },
    })
  ).id;
});

test.afterAll(async () => {
  await wipe();
  await prisma.$disconnect();
});

const api = () => playwrightRequest.newContext({ baseURL: BASE });
const asStaff = () => ({ Authorization: `Bearer ${staffToken}` });

test("незаполненные реквизиты — пустая карточка, а не отказ (§46)", async () => {
  const ctx = await api();
  const res = await ctx.get(`/api/v1/charger-operators/${operatorId}/accounting`, {
    headers: asStaff(),
  });
  expect(res.status()).toBe(200);
  const body = await res.json();
  expect(body.requisites).toBeNull();
  expect(body.operator.displayName).toBe("E2E accounting API");
  await ctx.dispose();
});

test("владелец ставит реквизиты, правка одной ставки не стирает адрес", async () => {
  const ctx = await api();

  const put = await ctx.put(`/api/v1/charger-operators/${operatorId}/accounting`, {
    headers: asStaff(),
    data: {
      legalName: "E2E Accounting s.r.o.",
      regNumber: "99998888",
      vatNumber: "SK9999888877",
      addressLine: "Hlavná 9",
      city: "Košice",
      country: "sk",
      vatRatePct: 20,
      revenueAccount: "8400",
    },
  });
  expect(put.status()).toBe(200);
  const saved = (await put.json()).requisites;
  // Код страны приводится к верхнему регистру: в документе он такой.
  expect(saved.country).toBe("SK");
  expect(saved.vatRatePct).toBe(20);
  // Начало финансового года без ответа — январь.
  expect(saved.fiscalYearStart).toBe(1);

  const patch = await ctx.put(`/api/v1/charger-operators/${operatorId}/accounting`, {
    headers: asStaff(),
    data: { vatRatePct: 10 },
  });
  const after = (await patch.json()).requisites;
  expect(after.vatRatePct).toBe(10);
  expect(after.legalName).toBe("E2E Accounting s.r.o.");
  expect(await prisma.operatorAccounting.count({ where: { operatorId } })).toBe(1);

  // §47 — реквизиты, попадающие в налоговый документ, остаются в журнале.
  const audit = await prisma.auditLog.findFirst({
    where: { entity: "OperatorAccounting", entityId: operatorId },
  });
  expect(audit).not.toBeNull();

  await ctx.dispose();
});

test("ставка НДС вне ноля-ста не сохраняется", async () => {
  const ctx = await api();
  const res = await ctx.put(`/api/v1/charger-operators/${operatorId}/accounting`, {
    headers: asStaff(),
    data: { vatRatePct: 120 },
  });
  expect(res.status()).toBe(422);
  const row = await prisma.operatorAccounting.findUniqueOrThrow({ where: { operatorId } });
  expect(Number(row.vatRatePct)).toBe(10);
  await ctx.dispose();
});

test("бухгалтер §47 читает реквизиты, но не правит", async () => {
  const ctx = await api();

  const read = await ctx.get(`/api/v1/charger-operators/${operatorId}/accounting`, {
    headers: { Authorization: `Bearer ${accountantToken}` },
  });
  expect(read.status()).toBe(200);
  expect((await read.json()).requisites.legalName).toBe("E2E Accounting s.r.o.");

  const write = await ctx.put(`/api/v1/charger-operators/${operatorId}/accounting`, {
    headers: { Authorization: `Bearer ${accountantToken}` },
    data: { legalName: "Not mine to rename" },
  });
  expect(write.status()).toBe(404);
  const row = await prisma.operatorAccounting.findUniqueOrThrow({ where: { operatorId } });
  expect(row.legalName).toBe("E2E Accounting s.r.o.");

  await ctx.dispose();
});

test("книги сети закрыты для токена без права staff (§47)", async () => {
  const ctx = await api();

  const requisites = await ctx.get(`/api/v1/charger-operators/${operatorId}/accounting`, {
    headers: { Authorization: `Bearer ${readToken}` },
  });
  expect(requisites.status()).toBe(401);

  const exported = await ctx.get(
    `/api/v1/charger-operators/${operatorId}/accounting/export?month=${month}&format=csv`,
    { headers: { Authorization: `Bearer ${readToken}` } },
  );
  expect(exported.status()).toBe(401);

  await ctx.dispose();
});

test("выгрузка месяца отдаётся по токену с правом staff (§46)", async () => {
  const ctx = await api();
  const res = await ctx.get(
    `/api/v1/charger-operators/${operatorId}/accounting/export?month=${month}&format=csv`,
    { headers: asStaff() },
  );
  expect(res.status()).toBe(200);
  expect(await res.text()).toContain("12");
  await ctx.dispose();
});

test("ошибочный чек возвращается в поддержку один раз (§46)", async () => {
  const ctx = await api();

  const filed = await ctx.post("/api/v1/receipt-claims", {
    headers: { Authorization: `Bearer ${accountantToken}` },
    data: {
      receiptId,
      reason: "REQUISITES",
      comment: "В чеке не тот номер НДС, просим исправить документ.",
    },
  });
  expect(filed.status()).toBe(201);
  expect((await filed.json()).claim.status).toBe("OPEN");

  const again = await ctx.post("/api/v1/receipt-claims", {
    headers: { Authorization: `Bearer ${accountantToken}` },
    data: { receiptId, reason: "VAT", comment: "Ещё раз про тот же документ." },
  });
  expect(again.status()).toBe(409);
  expect(await prisma.receiptClaim.count({ where: { receiptId } })).toBe(1);

  // Короткое «неверно» поддержке не поможет.
  const terse = await ctx.post("/api/v1/receipt-claims", {
    headers: { Authorization: `Bearer ${accountantToken}` },
    data: { receiptId, reason: "OTHER", comment: "нет" },
  });
  expect(terse.status()).toBe(422);

  const list = await ctx.get(`/api/v1/receipt-claims?operatorId=${operatorId}`, {
    headers: asStaff(),
  });
  expect(list.status()).toBe(200);
  expect((await list.json()).claims).toHaveLength(1);

  // Та же картина приходит вместе с реквизитами: чем сеть подписывается и
  // что по её документам открыто.
  const card = await ctx.get(`/api/v1/charger-operators/${operatorId}/accounting`, {
    headers: asStaff(),
  });
  expect((await card.json()).claims[0].receiptId).toBe(receiptId);

  await ctx.dispose();
});
