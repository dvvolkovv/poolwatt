// O-7 §15 — кабинет сети зарядок в API, а не только серверным действием.
//
// До 2026-12-09 завести пункт, провести его по мастеру §29, поставить условия
// брони §33, раскатать шаблон §31 или назначить комиссию франчайзи §52 могла
// только наша же страница. Сеть без человека с браузером — ERP, касса,
// партнёрская интеграция — не могла ничего.
//
// Проверяется то, ради чего методы делались: токен с правом `staff` проводит
// сеть и пункт целиком, токен без этого права не проходит, чужая сеть не
// открывается, а сотрудник без второго фактора §47 получает отказ и в API.

import { test, expect, request as playwrightRequest } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { mintToken } from "@/lib/api-tokens/token-service";
import { enableTwoFactor } from "./two-factor";

const prisma = new PrismaClient();

const PREFIX = "e2e_netapi_";
const SLUG = "e2e-netapi-network";
const SUB_SLUG = "e2e-netapi-franchisee";
const OTHER_SLUG = "e2e-netapi-other";
const ZONE = "E2ENETAPI";
const BASE = process.env.BASE_URL ?? "http://localhost:3000";

let ownerId: string;
let operatorId: string;
let subOperatorId: string;
let otherOperatorId: string;
let zoneId: string;
let staffToken: string;
let readToken: string;
let otherStaffToken: string;
let engineerToken: string;
let engineerId: string;

test.describe.configure({ mode: "serial" });

async function wipe() {
  const slugs = [SLUG, SUB_SLUG, OTHER_SLUG];
  await prisma.pricingRule.deleteMany({ where: { operator: { slug: { in: slugs } } } });
  await prisma.subpartnerAgreement.deleteMany({
    where: { OR: [{ head: { slug: { in: slugs } } }, { sub: { slug: { in: slugs } } }] },
  });
  await prisma.pointTemplate.deleteMany({ where: { operator: { slug: { in: slugs } } } });
  await prisma.reservationPolicy.deleteMany({
    where: { point: { operator: { slug: { in: slugs } } } },
  });
  await prisma.pointTariff.deleteMany({
    where: { point: { operator: { slug: { in: slugs } } } },
  });
  await prisma.pointConnector.deleteMany({
    where: { point: { operator: { slug: { in: slugs } } } },
  });
  await prisma.employee.deleteMany({ where: { operator: { slug: { in: slugs } } } });
  await prisma.staffRole.deleteMany({ where: { operator: { slug: { in: slugs } } } });
  await prisma.chargerOperatorApiKey.deleteMany({
    where: { operator: { slug: { in: slugs } } },
  });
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
  engineerId = await user("engineer");

  zoneId = (
    await prisma.gridZone.create({
      data: { code: ZONE, country: "SK", name: "E2E network API zone", currency: "EUR" },
    })
  ).id;

  const network = async (slug: string, name: string, claimedById: string | null) =>
    (
      await prisma.chargerOperator.create({
        data: {
          slug,
          displayName: name,
          ...(claimedById ? { claimedById, claimedAt: new Date() } : {}),
        },
      })
    ).id;

  operatorId = await network(SLUG, "E2E Network API", ownerId);
  subOperatorId = await network(SUB_SLUG, "E2E Network API franchisee", null);
  otherOperatorId = await network(OTHER_SLUG, "E2E Network API other", otherId);

  // §47 — право `staff` не выдаётся без включённого второго фактора.
  await enableTwoFactor(ownerId, "netapi-owner");
  await enableTwoFactor(otherId, "netapi-other");
  await enableTwoFactor(engineerId, "netapi-engineer");

  staffToken = (await mintToken(ownerId, { name: "e2e erp", scopes: ["read", "staff"] })).token;
  readToken = (await mintToken(ownerId, { name: "e2e reader", scopes: ["read"] })).token;
  otherStaffToken = (
    await mintToken(otherId, { name: "e2e other erp", scopes: ["read", "staff"] })
  ).token;

  // Сотрудник сети — субъект §47. Токен берётся при включённом факторе, а
  // потом фактор убирается: именно так выглядит отозванный фактор, и рабочий
  // метод должен это замечать.
  const role = await prisma.staffRole.create({
    data: { operatorId, name: "Engineer", permissions: ["points.read"] },
  });
  await prisma.employee.create({ data: { operatorId, userId: engineerId, roleId: role.id } });
  engineerToken = (
    await mintToken(engineerId, { name: "e2e engineer", scopes: ["read", "staff"] })
  ).token;
  await prisma.twoFactorRecoveryCode.deleteMany({ where: { userId: engineerId } });
  await prisma.userTwoFactor.deleteMany({ where: { userId: engineerId } });
});

test.afterAll(async () => {
  await wipe();
  await prisma.$disconnect();
});

const api = () => playwrightRequest.newContext({ baseURL: BASE });
/** Заголовок владельца сети. Функция, а не константа: токен родится в beforeAll. */
const asStaff = () => ({ Authorization: `Bearer ${staffToken}` });

test("токену без права staff кабинет сети не отдают", async () => {
  const ctx = await api();
  const res = await ctx.get("/api/v1/charger-operators/me", {
    headers: { Authorization: `Bearer ${readToken}` },
  });
  expect(res.status()).toBe(401);
  await ctx.dispose();
});

test("сотрудник без второго фактора получает отказ и в API (§47)", async () => {
  const ctx = await api();
  const res = await ctx.get("/api/v1/charger-operators/me", {
    headers: { Authorization: `Bearer ${engineerToken}` },
  });
  expect(res.status()).toBe(403);
  expect((await res.json()).error).toContain("§47");
  await ctx.dispose();
});

test("карточка сети читается и правится по токену (§28)", async () => {
  const ctx = await api();

  const mine = await ctx.get("/api/v1/charger-operators/me", { headers: asStaff() });
  expect(mine.status()).toBe(200);
  const list = await mine.json();
  expect(list.networks.map((n: { id: string }) => n.id)).toContain(operatorId);

  const patched = await ctx.patch(`/api/v1/charger-operators/${operatorId}`, {
    headers: asStaff(),
    data: {
      displayName: "E2E Network API renamed",
      description: "Сеть, которой правят из ERP.",
      email: "ops@example.com",
      phone: "",
    },
  });
  expect(patched.status()).toBe(200);
  const body = await patched.json();
  expect(body.network.displayName).toBe("E2E Network API renamed");
  // Пустая строка — это «не указано», а не значение.
  expect(body.network.phone).toBeNull();

  const row = await prisma.chargerOperator.findUniqueOrThrow({ where: { id: operatorId } });
  expect(row.displayName).toBe("E2E Network API renamed");
  expect(row.email).toBe("ops@example.com");

  await ctx.dispose();
});

test("чужую сеть по токену не тронуть", async () => {
  const ctx = await api();
  const res = await ctx.patch(`/api/v1/charger-operators/${operatorId}`, {
    headers: { Authorization: `Bearer ${otherStaffToken}` },
    data: { displayName: "Theirs now" },
  });
  expect(res.status()).toBe(403);
  const untouched = await prisma.chargerOperator.findUniqueOrThrow({ where: { id: operatorId } });
  expect(untouched.displayName).not.toBe("Theirs now");
  await ctx.dispose();
});

test("пункт §29 проходит мастер целиком и уходит на проверку", async () => {
  const ctx = await api();

  const created = await ctx.post("/api/v1/points", {
    headers: asStaff(),
    data: { operatorId, type: "CHARGING_STATION", name: "E2E API point" },
  });
  expect(created.status()).toBe(201);
  const pointId = (await created.json()).point.id as string;

  // §29.2 — строка есть до первого заполненного поля, и §29.4 сразу говорит,
  // чего не хватает.
  const fresh = await ctx.get(`/api/v1/points/${pointId}`, { headers: asStaff() });
  expect(fresh.status()).toBe(200);
  expect((await fresh.json()).point.missing).toContain("address");

  // Недозаполненный пункт на проверку не уходит, и отказ перечисляет, чего нет.
  const early = await ctx.post(`/api/v1/points/${pointId}/submit`, { headers: asStaff() });
  expect(early.status()).toBe(422);
  expect((await early.json()).missing).toContain("connectors");

  const step = async (name: string, payload: Record<string, unknown>) => {
    const res = await ctx.patch(`/api/v1/points/${pointId}`, {
      headers: asStaff(),
      data: { step: name, payload },
    });
    expect(res.status()).toBe(200);
    return res.json();
  };

  await step("address", {
    country: "SK",
    city: "Bratislava",
    addressLine: "Cesta 11",
    latitude: 48.16,
    longitude: 17.1,
    gridZoneId: zoneId,
    howToFind: "за киоском",
  });
  await step("equipment", {
    energySource: "SOLAR",
    connectors: [{ type: "CCS2", powerKw: 150, currentAc: false, quantity: 2 }],
  });
  await step("tariffs", {
    tariffs: [{ fromMinute: 0, toMinute: 1440, priceFiat: 0.39, currency: "EUR" }],
  });
  await step("payment", { paymentMethods: ["TOKEN"], visibility: "PUBLIC" });
  const ready = await step("hours", { open24: true });
  expect(ready.point.missing).toEqual([]);
  expect(ready.point.connectors[0].powerKw).toBe(150);

  const submitted = await ctx.post(`/api/v1/points/${pointId}/submit`, { headers: asStaff() });
  expect(submitted.status()).toBe(200);
  expect((await submitted.json()).point.status).toBe("REVIEW");

  // §33 — условия брони того же пункта.
  const policy = await ctx.put(`/api/v1/points/${pointId}/reservation-policy`, {
    headers: asStaff(),
    data: {
      enabled: true,
      walkUpConnectors: 1,
      feeFiat: 0.5,
      guaranteeFiat: 5,
      waitMinutes: 20,
      freeCancelMinutes: 15,
    },
  });
  expect(policy.status()).toBe(200);
  expect((await policy.json()).policy.enabled).toBe(true);
  const saved = await prisma.reservationPolicy.findUniqueOrThrow({ where: { pointId } });
  expect(saved.waitMinutes).toBe(20);

  // Пункты сети видны списком, и этот — среди них.
  const points = await ctx.get(`/api/v1/charger-operators/${operatorId}/points`, {
    headers: asStaff(),
  });
  expect(points.status()).toBe(200);
  expect((await points.json()).points.map((p: { id: string }) => p.id)).toContain(pointId);

  // Чужому пункт не виден вовсе.
  const foreign = await ctx.get(`/api/v1/points/${pointId}`, {
    headers: { Authorization: `Bearer ${otherStaffToken}` },
  });
  expect(foreign.status()).toBe(404);

  await ctx.dispose();
});

test("шаблон §31 заводится, раскатывается и стирается", async () => {
  const ctx = await api();

  const created = await ctx.post("/api/v1/point-templates", {
    headers: asStaff(),
    data: {
      operatorId,
      name: "E2E API template",
      tariffs: [{ fromMinute: 0, toMinute: 1440, priceFiat: 0.27, currency: "EUR" }],
      open24: true,
      paymentMethods: ["TOKEN"],
    },
  });
  expect(created.status()).toBe(201);
  const templateId = (await created.json()).template.id as string;

  const listed = await ctx.get(`/api/v1/point-templates?operatorId=${operatorId}`, {
    headers: asStaff(),
  });
  expect(listed.status()).toBe(200);
  expect((await listed.json()).templates.map((t: { id: string }) => t.id)).toContain(templateId);

  const applied = await ctx.post(`/api/v1/point-templates/${templateId}/apply`, {
    headers: asStaff(),
    data: { pointIds: null },
  });
  expect(applied.status()).toBe(200);
  expect((await applied.json()).applied).toBeGreaterThan(0);
  const tariffs = await prisma.pointTariff.findMany({
    where: { point: { operatorId } },
  });
  expect(tariffs.some((t) => Number(t.priceFiat) === 0.27)).toBe(true);

  const deleted = await ctx.delete(`/api/v1/point-templates/${templateId}`, { headers: asStaff() });
  expect(deleted.status()).toBe(200);
  expect(await prisma.pointTemplate.count({ where: { id: templateId } })).toBe(0);

  await ctx.dispose();
});

test("комиссия франчайзи §52 ставится по токену и оставляет версию §54", async () => {
  const ctx = await api();

  const res = await ctx.put(
    `/api/v1/charger-operators/${operatorId}/subpartners/${subOperatorId}`,
    { headers: asStaff(), data: { chargeFeePct: 7.5, active: true, note: "из ERP" } },
  );
  expect(res.status()).toBe(200);
  expect((await res.json()).agreement.chargeFeePct).toBe(7.5);

  const versions = await prisma.pricingRule.findMany({
    where: { scope: "SUBPARTNER_FEE", scopeId: subOperatorId },
  });
  expect(versions.length).toBeGreaterThan(0);

  const both = await ctx.get(`/api/v1/charger-operators/${operatorId}/subpartners`, {
    headers: asStaff(),
  });
  expect(both.status()).toBe(200);
  expect((await both.json()).asHead.map((r: { partnerId: string }) => r.partnerId)).toContain(
    subOperatorId,
  );

  // Франчайзи своей комиссии не назначает.
  const refused = await ctx.put(
    `/api/v1/charger-operators/${otherOperatorId}/subpartners/${subOperatorId}`,
    { headers: asStaff(), data: { chargeFeePct: 0 } },
  );
  expect(refused.status()).toBe(404);

  await ctx.dispose();
});

test("ключ сети §29.7 заводится, показывается один раз и отзывается", async () => {
  const ctx = await api();

  const created = await ctx.post(`/api/v1/charger-operators/${operatorId}/api-keys`, {
    headers: asStaff(),
    data: { label: "ERP gateway" },
  });
  expect(created.status()).toBe(201);
  const minted = await created.json();
  expect(minted.secret).toBeTruthy();
  const keyId = minted.key.id as string;

  // Ключ работает: им присылают цену сети (§54, метод оборудования).
  const pushed = await ctx.post(`/api/v1/charger-operators/${operatorId}/price`, {
    headers: { Authorization: `Bearer ${minted.secret}` },
    data: { pricePerKwh: 0.44, currency: "EUR" },
  });
  expect(pushed.status()).toBe(200);

  const listed = await ctx.get(`/api/v1/charger-operators/${operatorId}/api-keys`, {
    headers: asStaff(),
  });
  expect(listed.status()).toBe(200);
  const keys = (await listed.json()).keys as Record<string, unknown>[];
  const row = keys.find((k) => k.id === keyId)!;
  expect(row.label).toBe("ERP gateway");
  // Секрета в списке нет и быть не может: в базе только его хеш.
  expect(JSON.stringify(row)).not.toContain(minted.secret);

  const revoked = await ctx.delete(
    `/api/v1/charger-operators/${operatorId}/api-keys/${keyId}`,
    { headers: asStaff() },
  );
  expect(revoked.status()).toBe(200);

  // Отзыв действует сразу.
  const after = await ctx.post(`/api/v1/charger-operators/${operatorId}/price`, {
    headers: { Authorization: `Bearer ${minted.secret}` },
    data: { pricePerKwh: 9.99, currency: "EUR" },
  });
  expect(after.status()).toBe(401);

  await ctx.dispose();
});

test("отвязка сети от себя закрывает кабинет (§28)", async () => {
  const ctx = await api();

  const res = await ctx.delete(`/api/v1/charger-operators/${operatorId}/claim`, {
    headers: asStaff(),
  });
  expect(res.status()).toBe(200);

  const row = await prisma.chargerOperator.findUniqueOrThrow({ where: { id: operatorId } });
  expect(row.claimedById).toBeNull();

  // Отвязанная сеть больше не своя — и больше не видна в кабинете.
  const mine = await ctx.get("/api/v1/charger-operators/me", { headers: asStaff() });
  expect((await mine.json()).networks.map((n: { id: string }) => n.id)).not.toContain(operatorId);

  await ctx.dispose();
});
