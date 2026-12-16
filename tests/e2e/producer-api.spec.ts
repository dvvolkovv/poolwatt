// O-7 §15 — кабинет производителя в API, а не только серверным действием.
//
// До этого прогона правила продажи §30, пороги уведомлений §30, панель
// виджетов пульта, снятие аварии US-29, отзыв ключа счётчика и карточка
// объекта §12 существовали только как кнопки нашей страницы. Производитель
// с домашней автоматикой не мог ни поднять порог цены на вечер, ни погасить
// утёкший ключ.
//
// Доступ здесь — владелец компании, которой принадлежит объект, и сам
// человек для своих порогов и панелей: право `staff` §47 тут не при чём,
// это не работа в сети зарядок.

import { test, expect, request as playwrightRequest } from "@playwright/test";
import { Prisma } from "@prisma/client";
import { mintToken } from "@/lib/api-tokens/token-service";
import { E2E_BASE_URL, NO_PASSWORD_HASH, e2ePrisma } from "./env";

const prisma = e2ePrisma();

const PREFIX = "e2e_prodapi_";
const ZONE = "E2EPRODAPI";
const HANDLE = "e2e-prodapi-house";
const COMPANY = "E2E producer API s.r.o.";
const BASE = E2E_BASE_URL;

let ownerId: string;
let strangerId: string;
let companyId: string;
let assetId: string;
let producerId: string;
let zoneId: string;
let ownerToken: string;
let strangerToken: string;
let alertId: string;

test.describe.configure({ mode: "serial" });

async function wipe() {
  await prisma.alertRule.deleteMany({ where: { user: { username: { startsWith: PREFIX } } } });
  await prisma.dashboard.deleteMany({ where: { user: { username: { startsWith: PREFIX } } } });
  await prisma.assetAlert.deleteMany({ where: { asset: { company: { legalName: COMPANY } } } });
  await prisma.assetApiKey.deleteMany({ where: { asset: { company: { legalName: COMPANY } } } });
  await prisma.asset.deleteMany({ where: { company: { legalName: COMPANY } } });
  await prisma.company.deleteMany({ where: { legalName: COMPANY } });
  await prisma.producerProfile.deleteMany({ where: { producer: { handle: HANDLE } } });
  await prisma.producer.deleteMany({ where: { handle: HANDLE } });
  await prisma.gridZone.deleteMany({ where: { code: ZONE } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

test.beforeAll(async () => {
  await wipe();

  const user = async (name: string) =>
    (await prisma.user.create({ data: { username: `${PREFIX}${name}`, passwordHash: NO_PASSWORD_HASH } })).id;
  ownerId = await user("owner");
  strangerId = await user("stranger");

  zoneId = (
    await prisma.gridZone.create({
      data: { code: ZONE, country: "SK", name: "E2E producer API zone", currency: "EUR" },
    })
  ).id;

  companyId = (
    await prisma.company.create({
      data: {
        legalName: COMPANY,
        country: "SK",
        regNumber: "E2EPRODAPI",
        type: "PRODUCER",
        ownerUserId: ownerId,
      },
    })
  ).id;

  assetId = (
    await prisma.asset.create({
      data: {
        companyId,
        kind: "STORAGE",
        name: "E2E producer API battery",
        capacityKw: new Prisma.Decimal(10),
        storageKwh: new Prisma.Decimal(20),
        storedKwh: new Prisma.Decimal(12),
        gridZoneId: zoneId,
        status: "ACTIVE",
      },
    })
  ).id;

  producerId = (
    await prisma.producer.create({
      data: {
        slug: HANDLE,
        handle: HANDLE,
        displayName: "E2E producer API house",
        country: "SK",
        primarySource: "SOLAR",
        capacityKwh: new Prisma.Decimal(20),
        inverterKw: new Prisma.Decimal(10),
        rank: 9999,
        claimedById: ownerId,
        claimedAt: new Date(),
      },
    })
  ).id;

  alertId = (
    await prisma.assetAlert.create({
      data: { assetId, kind: "LINK_LOST", note: "Счётчик молчит двенадцать часов." },
    })
  ).id;

  ownerToken = (await mintToken(ownerId, { name: "e2e home", scopes: ["read", "trade"] })).token;
  strangerToken = (
    await mintToken(strangerId, { name: "e2e stranger", scopes: ["read", "trade"] })
  ).token;
});

test.afterAll(async () => {
  await wipe();
  await prisma.$disconnect();
});

const api = () => playwrightRequest.newContext({ baseURL: BASE });
const asOwner = () => ({ Authorization: `Bearer ${ownerToken}` });
const asStranger = () => ({ Authorization: `Bearer ${strangerToken}` });

test("правила продажи §30 читаются и ставятся по токену", async () => {
  const ctx = await api();

  const before = await ctx.get(`/api/v1/assets/${assetId}/sale-rules`, { headers: asOwner() });
  expect(before.status()).toBe(200);
  expect((await before.json()).rules.shareToMarketPct).toBe(100);

  const put = await ctx.put(`/api/v1/assets/${assetId}/sale-rules`, {
    headers: asOwner(),
    data: {
      minSalePrice: 0.12,
      shareToMarketPct: 60,
      shareToStoragePct: 30,
      shareToSelfPct: 10,
      reserveSocPct: 20,
    },
  });
  expect(put.status()).toBe(200);
  const rules = (await put.json()).rules;
  expect(rules.minSalePrice).toBe(0.12);
  expect(rules.reserveSocPct).toBe(20);

  await ctx.dispose();
});

test("доли, не дающие ста, не сохраняются", async () => {
  const ctx = await api();
  const res = await ctx.put(`/api/v1/assets/${assetId}/sale-rules`, {
    headers: asOwner(),
    data: { shareToMarketPct: 60, shareToStoragePct: 30, shareToSelfPct: 30 },
  });
  expect(res.status()).toBe(400);
  const asset = await prisma.asset.findUniqueOrThrow({ where: { id: assetId } });
  expect(asset.shareToMarketPct).toBe(60);
  await ctx.dispose();
});

test("чужой объект не существует: ни правил, ни ключей, ни аварий", async () => {
  const ctx = await api();

  const rules = await ctx.get(`/api/v1/assets/${assetId}/sale-rules`, { headers: asStranger() });
  expect(rules.status()).toBe(403);

  const alert = await ctx.patch(`/api/v1/assets/${assetId}/alerts/${alertId}`, {
    headers: asStranger(),
    data: { resolved: true, note: "Не моё, но попробую." },
  });
  expect(alert.status()).toBe(403);

  await ctx.dispose();
});

test("авария снимается с запиской, второй раз — 409 (US-29)", async () => {
  const ctx = await api();

  const empty = await ctx.patch(`/api/v1/assets/${assetId}/alerts/${alertId}`, {
    headers: asOwner(),
    data: { resolved: true, note: "" },
  });
  expect(empty.status()).toBe(422);

  const done = await ctx.patch(`/api/v1/assets/${assetId}/alerts/${alertId}`, {
    headers: asOwner(),
    data: { resolved: true, note: "Поменяли модем, связь вернулась." },
  });
  expect(done.status()).toBe(200);
  const row = await prisma.assetAlert.findUniqueOrThrow({ where: { id: alertId } });
  expect(row.resolvedAt).not.toBeNull();
  expect(row.resolutionNote).toContain("модем");

  const again = await ctx.patch(`/api/v1/assets/${assetId}/alerts/${alertId}`, {
    headers: asOwner(),
    data: { resolved: true, note: "Ещё раз." },
  });
  expect(again.status()).toBe(409);

  await ctx.dispose();
});

test("ключ счётчика выдаётся и гасится из той же системы (§15)", async () => {
  const ctx = await api();

  const issued = await ctx.post(`/api/v1/assets/${assetId}/keys`, {
    headers: asOwner(),
    data: { label: "e2e inverter" },
  });
  expect(issued.status()).toBe(201);
  const keyId = (await issued.json()).key.id as string;

  const stranger = await ctx.delete(`/api/v1/assets/${assetId}/keys/${keyId}`, {
    headers: asStranger(),
  });
  expect(stranger.status()).toBe(403);

  const revoked = await ctx.delete(`/api/v1/assets/${assetId}/keys/${keyId}`, {
    headers: asOwner(),
  });
  expect(revoked.status()).toBe(200);
  const key = await prisma.assetApiKey.findUniqueOrThrow({ where: { id: keyId } });
  expect(key.revokedAt).not.toBeNull();

  await ctx.dispose();
});

test("пороги §30 ставятся, выключаются и убираются", async () => {
  const ctx = await api();

  const created = await ctx.post("/api/v1/me/alert-rules", {
    headers: asOwner(),
    data: { kind: "PRICE_ABOVE", zoneId, threshold: 0.3 },
  });
  expect(created.status()).toBe(201);
  const ruleId = (await created.json()).rule.id as string;

  // Цена без зоны — не порог, а пожелание.
  const noZone = await ctx.post("/api/v1/me/alert-rules", {
    headers: asOwner(),
    data: { kind: "PRICE_BELOW", threshold: 0.1 },
  });
  expect(noZone.status()).toBe(400);

  const soc = await ctx.post("/api/v1/me/alert-rules", {
    headers: asOwner(),
    data: { kind: "SOC_BELOW", assetId, threshold: 20 },
  });
  expect(soc.status()).toBe(201);

  const list = await ctx.get("/api/v1/me/alert-rules", { headers: asOwner() });
  expect((await list.json()).rules).toHaveLength(2);

  const off = await ctx.patch(`/api/v1/me/alert-rules/${ruleId}`, {
    headers: asOwner(),
    data: { active: false },
  });
  expect(off.status()).toBe(200);
  expect(
    (await prisma.alertRule.findUniqueOrThrow({ where: { id: ruleId } })).active,
  ).toBe(false);

  // Чужой порог не существует.
  const stranger = await ctx.delete(`/api/v1/me/alert-rules/${ruleId}`, {
    headers: asStranger(),
  });
  expect(stranger.status()).toBe(404);

  const removed = await ctx.delete(`/api/v1/me/alert-rules/${ruleId}`, { headers: asOwner() });
  expect(removed.status()).toBe(200);

  await ctx.dispose();
});

test("панель виджетов пульта складывается под именем (§30, §31)", async () => {
  const ctx = await api();

  const saved = await ctx.put("/api/v1/me/dashboards", {
    headers: asOwner(),
    data: {
      name: "Вечер",
      widgets: [
        { key: "nowKw", size: "M" },
        { key: "stored", size: "S" },
      ],
    },
  });
  expect(saved.status()).toBe(200);
  // Первая панель становится той, с которой пульт открывается.
  expect((await saved.json()).dashboard.isDefault).toBe(true);

  const again = await ctx.put("/api/v1/me/dashboards", {
    headers: asOwner(),
    data: { name: "Вечер", widgets: [{ key: "stored", size: "L" }] },
  });
  expect(again.status()).toBe(200);
  expect(await prisma.dashboard.count({ where: { userId: ownerId } })).toBe(1);

  const list = await ctx.get("/api/v1/me/dashboards", { headers: asOwner() });
  expect((await list.json()).dashboards[0].widgets).toEqual([{ key: "stored", size: "L" }]);

  // Плитки, которой нет в каталоге, не бывает — это 400, а не поломка.
  const unknown = await ctx.put("/api/v1/me/dashboards", {
    headers: asOwner(),
    data: { name: "Выдумка", widgets: [{ key: "nosuchwidget", size: "S" }] },
  });
  expect(unknown.status()).toBe(400);

  const removed = await ctx.delete(`/api/v1/me/dashboards/${encodeURIComponent("Вечер")}`, {
    headers: asOwner(),
  });
  expect(removed.status()).toBe(200);
  expect(await prisma.dashboard.count({ where: { userId: ownerId } })).toBe(0);

  await ctx.dispose();
});

test("карточка объекта §12 правится и отвязывается", async () => {
  const ctx = await api();

  const patched = await ctx.patch(`/api/v1/producers/${producerId}`, {
    headers: asOwner(),
    data: {
      displayName: "E2E producer API renamed",
      bio: "Дом с батареей и зарядкой во дворе.",
      websiteUrl: "",
      founded: 2021,
      ceo: "Хозяин дома",
    },
  });
  expect(patched.status()).toBe(200);
  const body = (await patched.json()).producer;
  expect(body.displayName).toBe("E2E producer API renamed");
  // Пустая строка — это «не указано», а не пустая ссылка.
  expect(body.websiteUrl).toBeNull();
  expect(body.profile.founded).toBe(2021);

  const stranger = await ctx.patch(`/api/v1/producers/${producerId}`, {
    headers: asStranger(),
    data: { displayName: "Theirs now" },
  });
  expect(stranger.status()).toBe(404);

  const unlinked = await ctx.delete(`/api/v1/producers/${producerId}/claim`, {
    headers: asOwner(),
  });
  expect(unlinked.status()).toBe(200);
  const row = await prisma.producer.findUniqueOrThrow({ where: { id: producerId } });
  expect(row.claimedById).toBeNull();

  await ctx.dispose();
});
