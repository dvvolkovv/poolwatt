// O-7 §15 — панель оператора платформы в API, а не только в браузере.
//
// До этого прогона всё, что делает оператор — открыть зону, свести реестр,
// принять пункт, решить по материалу, одобрить подрядчика, ответить по
// возвращённому чеку, — существовало только внутри нашей админской
// страницы. Значит, модерация упиралась в одного человека с браузером:
// очередь нельзя было ни раздать, ни поставить на расписание, ни показать
// внешней системе контроля.
//
// Проверяется то, ради чего методы делались: очередь видна одним ответом,
// решения принимаются по токену оператора, отказ без слов не проходит, а
// токен не-оператора не открывает ничего.

import { test, expect, request as playwrightRequest } from "@playwright/test";
import { Prisma } from "@prisma/client";
import { mintToken } from "@/lib/api-tokens/token-service";
import { E2E_BASE_URL, NO_PASSWORD_HASH, e2ePrisma } from "./env";

const prisma = e2ePrisma();

const PREFIX = "e2e_adminapi_";
const SLUG = "e2e-adminapi-network";
const ZONE_A = "E2EADMA";
const ZONE_B = "E2EADMB";
const COMPANY = "E2E admin API s.r.o.";
const CONTRACTOR = "E2E admin API contractor";
const BASE = E2E_BASE_URL;

let operatorId: string;
let ownerId: string;
let operatorToken: string;
let plainToken: string;
let networkId: string;
let zoneAId: string;
let zoneBId: string;
let companyId: string;
let pointId: string;
let contentId: string;
let contractorId: string;
let buildRequestId: string;
let claimId: string;
let planId: string;

test.describe.configure({ mode: "serial" });

async function wipe() {
  await prisma.receiptClaim.deleteMany({ where: { operator: { slug: SLUG } } });
  await prisma.receipt.deleteMany({
    where: { payment: { point: { operator: { slug: SLUG } } } },
  });
  await prisma.payment.deleteMany({ where: { point: { operator: { slug: SLUG } } } });
  await prisma.wallet.deleteMany({ where: { zone: { code: { in: [ZONE_A, ZONE_B] } } } });
  await prisma.operatorAccounting.deleteMany({ where: { operator: { slug: SLUG } } });
  await prisma.marketingContent.deleteMany({ where: { operator: { slug: SLUG } } });
  await prisma.acceptancePoint.deleteMany({ where: { operator: { slug: SLUG } } });
  await prisma.partnerPlan.deleteMany({ where: { operator: { slug: SLUG } } });
  await prisma.roamingAgreement.deleteMany({
    where: { homeZone: { code: { in: [ZONE_A, ZONE_B] } } },
  });
  await prisma.chargerOperator.deleteMany({ where: { slug: SLUG } });
  await prisma.platformFeePlan.deleteMany({ where: { name: { startsWith: "E2E admin API" } } });
  await prisma.listingApplication.deleteMany({ where: { company: { legalName: COMPANY } } });
  await prisma.screeningCheck.deleteMany({ where: { company: { legalName: COMPANY } } });
  await prisma.company.deleteMany({ where: { legalName: COMPANY } });
  await prisma.contractorMember.deleteMany({
    where: { contractor: { displayName: CONTRACTOR } },
  });
  await prisma.contractor.deleteMany({ where: { displayName: CONTRACTOR } });
  await prisma.buildRequest.deleteMany({
    where: { user: { username: { startsWith: PREFIX } } },
  });
  await prisma.gridZone.deleteMany({ where: { code: { in: [ZONE_A, ZONE_B] } } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

test.beforeAll(async () => {
  await wipe();

  operatorId = (
    await prisma.user.create({
      data: { username: `${PREFIX}operator`, passwordHash: NO_PASSWORD_HASH, role: "ADMIN" },
    })
  ).id;
  ownerId = (
    await prisma.user.create({
      data: {
        username: `${PREFIX}owner`,
        passwordHash: NO_PASSWORD_HASH,
        name: "Хозяин дома",
        phone: "+421900000000",
      },
    })
  ).id;

  operatorToken = (
    await mintToken(operatorId, { name: "e2e operator", scopes: ["read"] })
  ).token;
  plainToken = (await mintToken(ownerId, { name: "e2e plain", scopes: ["read"] })).token;

  const zone = async (code: string, name: string) =>
    (
      await prisma.gridZone.create({
        data: { code, country: "SK", name, currency: "EUR" },
      })
    ).id;
  zoneAId = await zone(ZONE_A, "E2E admin API zone A");
  zoneBId = await zone(ZONE_B, "E2E admin API zone B");

  networkId = (
    await prisma.chargerOperator.create({
      data: {
        slug: SLUG,
        displayName: "E2E admin API network",
        claimedById: ownerId,
        claimedAt: new Date(),
      },
    })
  ).id;

  // §29.4 — карточка пункта, ждущая решения.
  pointId = (
    await prisma.acceptancePoint.create({
      data: {
        operatorId: networkId,
        type: "CHARGING_STATION",
        name: "E2E admin API point",
        status: "REVIEW",
        submittedAt: new Date(),
        country: "SK",
        city: "Košice",
        latitude: 48.72,
        longitude: 21.25,
        gridZoneId: zoneAId,
        paymentMethods: ["TOKEN"],
      },
    })
  ).id;

  // §41 — материал, ждущий модерации.
  contentId = (
    await prisma.marketingContent.create({
      data: {
        operatorId: networkId,
        type: "NEWS",
        title: "E2E admin API news",
        body: "Новость сети, ждущая решения оператора.",
        status: "REVIEW",
        submittedAt: new Date(),
      },
    })
  ).id;

  // §50 — заявка подрядчика о себе.
  contractorId = (
    await prisma.contractor.create({
      data: {
        slug: "e2e-adminapi-contractor",
        entityType: "LEGAL_ENTITY",
        displayName: CONTRACTOR,
        legalName: "E2E admin API contractor s.r.o.",
        registrationNumber: "55556666",
        country: "SK",
        city: "Košice",
        bio: "Ставим панели и зарядки.",
        contactEmail: "adminapi@example.com",
        contactPhone: "+421900555666",
        status: "PENDING",
        members: { create: { userId: ownerId, role: "OWNER" } },
      },
    })
  ).id;

  // §50 — заявка о строительстве без исполнителя.
  buildRequestId = (
    await prisma.buildRequest.create({
      data: {
        userId: ownerId,
        status: "OPEN",
        source: "SOLAR",
        peakKw: 8,
        wantPowerbank: false,
        wantEvCharger: false,
        evPublicForSale: false,
        country: "SK",
        city: "Košice",
        addressLine: "Hlavná 1",
        siteType: "PRIVATE_HOUSE",
        roofOrientation: "S",
        budget: "FROM_15K_TO_30K",
        timeline: "WITHIN_YEAR",
      },
    })
  ).id;

  // §4 — компания с заявкой на листинг.
  companyId = (
    await prisma.company.create({
      data: {
        legalName: COMPANY,
        country: "SK",
        regNumber: "E2EADMINAPI",
        type: "PRODUCER",
        ownerUserId: ownerId,
      },
    })
  ).id;
  await prisma.listingApplication.create({
    data: { companyId, status: "SUBMITTED", submittedAt: new Date() },
  });

  // §46 — возвращённый чек. Реквизиты нужны, чтобы исправлять было что.
  await prisma.operatorAccounting.create({
    data: {
      operatorId: networkId,
      legalName: "E2E admin API network s.r.o.",
      regNumber: "11112222",
      vatNumber: "SK1111222233",
      addressLine: "Hlavná 2",
      city: "Košice",
      country: "SK",
      vatRatePct: new Prisma.Decimal(20),
    },
  });
  const at = new Date();
  const wallet = await prisma.wallet.create({
    data: { ownerUserId: ownerId, zoneId: zoneAId },
  });
  const payment = await prisma.payment.create({
    data: {
      walletId: wallet.id,
      zoneId: zoneAId,
      pointId,
      startedAt: at,
      endedAt: at,
      requestedKwh: new Prisma.Decimal(10),
      kwhFromBalance: new Prisma.Decimal(10),
      amountFiat: new Prisma.Decimal(4),
      status: "CAPTURED",
      capturedAt: at,
    },
  });
  const receipt = await prisma.receipt.create({
    data: {
      number: `PW-E2EADM-${Date.now().toString().slice(-6)}`,
      verifyCode: Array.from(
        { length: 32 },
        () => "0123456789abcdef"[Math.floor(Math.random() * 16)],
      ).join(""),
      paymentId: payment.id,
      burnedTokenIds: [],
      totalKwh: new Prisma.Decimal(10),
      totalFiat: new Prisma.Decimal(4),
      currency: "EUR",
      issuedAt: at,
      breakdown: { kind: "charge", kwhFromBalance: 10 } as Prisma.InputJsonValue,
    },
  });
  claimId = (
    await prisma.receiptClaim.create({
      data: {
        receiptId: receipt.id,
        operatorId: networkId,
        claimedById: ownerId,
        reason: "REQUISITES",
        comment: "В чеке не тот номер НДС.",
        openKey: "open",
      },
    })
  ).id;
});

test.afterAll(async () => {
  await wipe();
  await prisma.$disconnect();
});

const api = () => playwrightRequest.newContext({ baseURL: BASE });
const asOperator = () => ({ Authorization: `Bearer ${operatorToken}` });
const asPlain = () => ({ Authorization: `Bearer ${plainToken}` });

test("панель оператора отдаёт все очереди одним ответом (§9)", async () => {
  const ctx = await api();

  const res = await ctx.get("/api/v1/admin/queues", { headers: asOperator() });
  expect(res.status()).toBe(200);
  const body = await res.json();
  expect(Object.keys(body.queues).sort()).toEqual(
    ["buildRequests", "content", "contractors", "listings", "points", "receiptClaims"].sort(),
  );
  expect(body.queues.points).toBeGreaterThanOrEqual(1);
  expect(body.queues.content).toBeGreaterThanOrEqual(1);
  expect(body.queues.contractors).toBeGreaterThanOrEqual(1);
  expect(body.queues.receiptClaims).toBeGreaterThanOrEqual(1);
  expect(body.waiting).toBeGreaterThanOrEqual(4);

  await ctx.dispose();
});

test("токен не-оператора не открывает ничего в панели", async () => {
  const ctx = await api();
  for (const path of [
    "/api/v1/admin/queues",
    "/api/v1/admin/points",
    "/api/v1/admin/content",
    "/api/v1/admin/contractors",
    "/api/v1/admin/build-requests",
    "/api/v1/admin/receipt-claims",
    "/api/v1/admin/listing-applications",
    "/api/v1/admin/fee-plans",
    "/api/v1/admin/roaming/corridors",
  ]) {
    const res = await ctx.get(path, { headers: asPlain() });
    expect(res.status(), path).toBe(403);
  }
  const run = await ctx.post("/api/v1/admin/reconciliation", { headers: asPlain() });
  expect(run.status()).toBe(403);
  await ctx.dispose();
});

test("карточка пункта §29.4 решается по токену; отказ без слов не проходит", async () => {
  const ctx = await api();

  const queue = await ctx.get("/api/v1/admin/points", { headers: asOperator() });
  expect(queue.status()).toBe(200);
  const waiting = (await queue.json()).points as { id: string; operator: { name: string } }[];
  const row = waiting.find((p) => p.id === pointId);
  expect(row).toBeDefined();
  expect(row!.operator.name).toBe("E2E admin API network");

  const silent = await ctx.patch(`/api/v1/admin/points/${pointId}`, {
    headers: asOperator(),
    data: { approved: false },
  });
  expect(silent.status()).toBe(422);

  const decided = await ctx.patch(`/api/v1/admin/points/${pointId}`, {
    headers: asOperator(),
    data: { approved: true, note: "Фото и мощность сходятся." },
  });
  expect(decided.status()).toBe(200);
  // §29 — одобренный пункт идёт в тест, а на карту попадает с первым
  // отчётом оборудования; «одобрено» и «опубликовано» — не одно и то же.
  expect((await decided.json()).point.status).toBe("TEST");

  // Второй раз решать нечего: пункт уже не на проверке.
  const again = await ctx.patch(`/api/v1/admin/points/${pointId}`, {
    headers: asOperator(),
    data: { approved: true, note: "Ещё раз." },
  });
  expect(again.status()).toBe(409);

  await ctx.dispose();
});

test("материал §41 решается по токену, и партнёр получает причину", async () => {
  const ctx = await api();

  const queue = await ctx.get("/api/v1/admin/content", { headers: asOperator() });
  const waiting = (await queue.json()).content as { id: string }[];
  expect(waiting.map((c) => c.id)).toContain(contentId);

  const refused = await ctx.patch(`/api/v1/admin/content/${contentId}`, {
    headers: asOperator(),
    data: { approved: false, note: "Уберите обещание цены, которой нет в тарифе." },
  });
  expect(refused.status()).toBe(200);
  const row = await prisma.marketingContent.findUniqueOrThrow({ where: { id: contentId } });
  expect(row.status).toBe("REJECTED");
  expect(row.reviewNote).toContain("тарифе");

  await ctx.dispose();
});

test("подрядчик §50 одобряется с запиской; повторное решение — 409", async () => {
  const ctx = await api();

  const queue = await ctx.get("/api/v1/admin/contractors", { headers: asOperator() });
  expect((await queue.json()).contractors.map((c: { id: string }) => c.id)).toContain(
    contractorId,
  );

  const silent = await ctx.patch(`/api/v1/admin/contractors/${contractorId}`, {
    headers: asOperator(),
    data: { status: "APPROVED", note: "" },
  });
  expect(silent.status()).toBe(422);

  const approved = await ctx.patch(`/api/v1/admin/contractors/${contractorId}`, {
    headers: asOperator(),
    data: { status: "APPROVED", note: "Документы в порядке, две проверенные стройки." },
  });
  expect(approved.status()).toBe(200);
  expect(
    (await prisma.contractor.findUniqueOrThrow({ where: { id: contractorId } })).reviewedById,
  ).toBe(operatorId);

  const again = await ctx.patch(`/api/v1/admin/contractors/${contractorId}`, {
    headers: asOperator(),
    data: { status: "REJECTED", note: "Передумали." },
  });
  expect(again.status()).toBe(409);

  await ctx.dispose();
});

test("заявка о строительстве §50 сводится с исполнителем и закрывается", async () => {
  const ctx = await api();

  const queue = await ctx.get("/api/v1/admin/build-requests", { headers: asOperator() });
  const row = (await queue.json()).requests.find(
    (r: { id: string }) => r.id === buildRequestId,
  );
  expect(row.owner.phone).toBe("+421900000000");

  const silent = await ctx.patch(`/api/v1/admin/build-requests/${buildRequestId}`, {
    headers: asOperator(),
    data: { status: "MATCHED" },
  });
  expect(silent.status()).toBe(400);

  const matched = await ctx.patch(`/api/v1/admin/build-requests/${buildRequestId}`, {
    headers: asOperator(),
    data: { status: "MATCHED", note: "Свели с подрядчиком из Кошице." },
  });
  expect(matched.status()).toBe(200);

  // «Выполнено» — итог, записка не нужна.
  const done = await ctx.patch(`/api/v1/admin/build-requests/${buildRequestId}`, {
    headers: asOperator(),
    data: { status: "FULFILLED" },
  });
  expect(done.status()).toBe(200);

  const back = await ctx.patch(`/api/v1/admin/build-requests/${buildRequestId}`, {
    headers: asOperator(),
    data: { status: "CANCELLED", note: "Поздно." },
  });
  expect(back.status()).toBe(409);

  await ctx.dispose();
});

test("возвращённый чек §46 исправляется новой версией документа", async () => {
  const ctx = await api();

  const queue = await ctx.get("/api/v1/admin/receipt-claims", { headers: asOperator() });
  expect((await queue.json()).claims.map((c: { id: string }) => c.id)).toContain(claimId);

  const nonsense = await ctx.post(`/api/v1/admin/receipt-claims/${claimId}/correction`, {
    headers: asOperator(),
    data: { changes: [{ field: "totalFiat", after: 1 }] },
  });
  // Суммы чека — это то, что случилось, а не то, что он говорит.
  expect(nonsense.status()).toBe(409);

  const corrected = await ctx.post(`/api/v1/admin/receipt-claims/${claimId}/correction`, {
    headers: asOperator(),
    data: {
      changes: [{ field: "network.vatNumber", after: "SK9999888877" }],
      note: "Поправлен номер НДС сети.",
    },
  });
  expect(corrected.status()).toBe(201);
  const issuedId = (await corrected.json()).issuedReceiptId as string;
  expect(issuedId).toBeTruthy();

  const claim = await prisma.receiptClaim.findUniqueOrThrow({ where: { id: claimId } });
  expect(claim.status).not.toBe("OPEN");

  // Та же претензия второй раз — состояние, а не ошибка запроса.
  const again = await ctx.post(`/api/v1/admin/receipt-claims/${claimId}/correction`, {
    headers: asOperator(),
    data: { changes: [{ field: "taxNote", after: "Ещё раз" }] },
  });
  expect(again.status()).toBe(409);

  await ctx.dispose();
});

test("проверка компании US-02 записывается только с доказательством", async () => {
  const ctx = await api();

  const empty = await ctx.post(`/api/v1/admin/companies/${companyId}/screening`, {
    headers: asOperator(),
    data: { kind: "KYB", result: "CLEAR", evidence: "" },
  });
  expect(empty.status()).toBe(422);

  const recorded = await ctx.post(`/api/v1/admin/companies/${companyId}/screening`, {
    headers: asOperator(),
    data: {
      kind: "KYB",
      result: "CLEAR",
      evidence: "ORSR, výpis zo dňa 2026-12-09, oddiel Sro, vložka 12345/V.",
    },
  });
  expect(recorded.status()).toBe(201);

  const queue = await ctx.get("/api/v1/admin/listing-applications", { headers: asOperator() });
  const row = (await queue.json()).applications.find(
    (a: { company: { id: string } }) => a.company.id === companyId,
  );
  expect(row).toBeDefined();

  await ctx.dispose();
});

test("сверка реестра §16.11 запускается по токену и говорит, что сверила", async () => {
  const ctx = await api();
  const res = await ctx.post("/api/v1/admin/reconciliation", { headers: asOperator() });
  expect(res.status()).toBe(200);
  const body = await res.json();
  expect(typeof body.driftCount).toBe("number");
  expect(typeof body.checked).toBe("number");
  // Проверка, которая ничего не сравнила, — новость, поэтому список проверок
  // приходит с числами по каждой.
  expect(Array.isArray(body.checks)).toBe(true);
  expect(body.checks.length).toBeGreaterThan(0);
  await ctx.dispose();
});

test("тарифный план §53 заводится и назначается сети", async () => {
  const ctx = await api();

  const created = await ctx.post("/api/v1/admin/fee-plans", {
    headers: asOperator(),
    data: {
      name: "E2E admin API plan",
      tier: "BASIC",
      tradeFeePct: 1,
      chargeFeePct: 2,
      bookingFeePct: 0,
      subscriptionFiat: 0,
      subscriptionPeriod: "month",
      currency: "EUR",
    },
  });
  expect(created.status()).toBe(201);
  planId = (await created.json()).plan.id as string;

  const assigned = await ctx.put("/api/v1/admin/partner-plans", {
    headers: asOperator(),
    data: { planId, operatorId: networkId, overrideChargeFeePct: 1.5 },
  });
  expect(assigned.status()).toBe(200);
  const row = await prisma.partnerPlan.findFirstOrThrow({ where: { operatorId: networkId } });
  expect(row.planId).toBe(planId);
  // Поверх плана написана только названная ставка.
  expect(row.overrides).toEqual({ chargeFeePct: 1.5 });

  const both = await ctx.put("/api/v1/admin/partner-plans", {
    headers: asOperator(),
    data: { planId, operatorId: networkId, companyId },
  });
  expect(both.status()).toBe(400);

  const plans = await ctx.get("/api/v1/admin/fee-plans", { headers: asOperator() });
  expect((await plans.json()).plans.map((p: { id: string }) => p.id)).toContain(planId);

  await ctx.dispose();
});

test("роуминговый коридор §8 заводится и читается", async () => {
  const ctx = await api();

  const saved = await ctx.put("/api/v1/admin/roaming/corridors", {
    headers: asOperator(),
    data: {
      homeZone: ZONE_A,
      visitedZone: ZONE_B,
      partnerName: "E2E admin API roaming partner",
      feePct: 5,
      dailyLimitKwh: 100,
      enabled: true,
    },
  });
  expect(saved.status()).toBe(200);

  const same = await ctx.put("/api/v1/admin/roaming/corridors", {
    headers: asOperator(),
    data: {
      homeZone: ZONE_A,
      visitedZone: ZONE_A,
      partnerName: "E2E admin API roaming partner",
      feePct: 5,
      enabled: true,
    },
  });
  // Коридор из зоны в неё же — не коридор.
  expect(same.status()).toBe(400);

  const list = await ctx.get("/api/v1/admin/roaming/corridors", { headers: asOperator() });
  const row = (await list.json()).corridors.find(
    (c: { partnerName: string }) => c.partnerName === "E2E admin API roaming partner",
  );
  expect(row).toMatchObject({ homeZone: ZONE_A, visitedZone: ZONE_B, feePct: 5 });

  await ctx.dispose();
});

test("пересчёт спота в зоне отвечает честно, когда источник закрыт (§6)", async () => {
  const ctx = await api();
  const res = await ctx.post(`/api/v1/admin/zones/${zoneBId}/refresh`, {
    headers: asOperator(),
  });
  // Либо источник включён и кривая пришла, либо он закрыт — и это 503 с
  // причиной, а не ошибка звонящего.
  expect([200, 503, 502]).toContain(res.status());
  const body = await res.json();
  if (res.status() === 200) expect(typeof body.stored).toBe("number");
  else expect(typeof body.error).toBe("string");
  await ctx.dispose();
});
