// O-7 §15 — бронь в API, а не только серверным действием.
//
// До этого забронировать разъём могла только наша же страница: нативный
// клиент, встроенная система машины и партнёрская интеграция войти не могли
// вовсе. Проверяется то, ради чего метод делался: токен с правом `book`
// бронирует, повтор с тем же ключом не бронирует второй раз, продление и
// отмена работают, а токен без права `book` не бронирует ничего.

import { test, expect, request as playwrightRequest } from "@playwright/test";
import { Prisma } from "@prisma/client";
import bcrypt from "bcryptjs";
import { mintToken } from "@/lib/api-tokens/token-service";
import { E2E_BASE_URL, FIXTURE_PASSWORD, NO_PASSWORD_HASH, e2ePrisma } from "./env";

const prisma = e2ePrisma();

const DRIVER = { username: "e2e_resapi_driver", password: FIXTURE_PASSWORD };
const OWNER = { username: "e2e_resapi_owner", password: FIXTURE_PASSWORD };
const SLUG = "e2e-resapi-network";
const ZONE = "E2ERESAPI";
const BASE = E2E_BASE_URL;

let driverId: string;
let connectorId: string;
let walletId: string;
let bookToken: string;
let readToken: string;

test.describe.configure({ mode: "serial" });

async function wipe() {
  await prisma.receipt.deleteMany({
    where: { reservation: { point: { operator: { slug: SLUG } } } },
  });
  await prisma.reservation.deleteMany({ where: { point: { operator: { slug: SLUG } } } });
  await prisma.acceptancePoint.deleteMany({ where: { operator: { slug: SLUG } } });
  await prisma.chargerOperator.deleteMany({ where: { slug: SLUG } });
  await prisma.coopMember.deleteMany({ where: { coop: { name: `${SLUG}-coop` } } });
  await prisma.cooperative.deleteMany({ where: { name: `${SLUG}-coop` } });
  await prisma.wallet.deleteMany({ where: { zone: { code: ZONE } } });
  await prisma.company.deleteMany({ where: { regNumber: `${SLUG}-reg` } });
  await prisma.gridZone.deleteMany({ where: { code: ZONE } });
  await prisma.user.deleteMany({
    where: { username: { in: [DRIVER.username, OWNER.username] } },
  });
}

test.beforeAll(async () => {
  await wipe();

  const hash = await bcrypt.hash(DRIVER.password, 10);
  const owner = await prisma.user.create({
    data: { username: OWNER.username, passwordHash: hash },
  });
  driverId = (
    await prisma.user.create({ data: { username: DRIVER.username, passwordHash: hash } })
  ).id;

  const zone = await prisma.gridZone.create({
    data: { code: ZONE, country: "SK", name: "E2E reservations API zone", currency: "EUR" },
  });

  // §34 — бронь требует KYC, а он живёт на членстве в кооперативе.
  const company = await prisma.company.create({
    data: {
      legalName: "E2E reservations API coop",
      country: "SK",
      regNumber: `${SLUG}-reg`,
      type: "COOPERATIVE",
      kybStatus: "APPROVED",
      ownerUserId: owner.id,
    },
  });
  const coop = await prisma.cooperative.create({
    data: { name: `${SLUG}-coop`, zoneId: zone.id, companyId: company.id },
  });
  await prisma.coopMember.create({
    data: {
      coopId: coop.id,
      userId: driverId,
      status: "ACTIVE",
      shares: 1,
      kycVerifiedAt: new Date(),
    },
  });

  walletId = (
    await prisma.wallet.create({
      data: {
        ownerUserId: driverId,
        zoneId: zone.id,
        fiatBalance: new Prisma.Decimal(40),
        reservedFiat: new Prisma.Decimal(0),
      },
    })
  ).id;

  const operator = await prisma.chargerOperator.create({
    data: {
      slug: SLUG,
      displayName: "E2E Reservations API Network",
      claimedById: owner.id,
      claimedAt: new Date(),
    },
  });

  const point = await prisma.acceptancePoint.create({
    data: {
      operatorId: operator.id,
      type: "CHARGING_STATION",
      name: "E2E Reservations API Point",
      status: "PUBLISHED",
      publishedAt: new Date(),
      country: "SK",
      city: "Bratislava",
      addressLine: "Cesta 9",
      latitude: 48.1611,
      longitude: 17.0999,
      howToFind: "by the kiosk",
      energySource: "SOLAR",
      open24: true,
      paymentMethods: ["TOKEN"],
      gridZoneId: zone.id,
      connectors: {
        create: [
          {
            type: "CCS2",
            powerKw: new Prisma.Decimal(150),
            currentAc: false,
            quantity: 1,
            status: "FREE",
            statusAt: new Date(),
          },
        ],
      },
      tariffs: {
        create: [
          {
            fromMinute: 0,
            toMinute: 1440,
            priceFiat: new Prisma.Decimal(0.41),
            currency: "EUR",
            priceTokens: new Prisma.Decimal(1),
          },
        ],
      },
    },
    include: { connectors: true },
  });
  connectorId = point.connectors[0].id;

  // §33 — условия брони: плата, гарантия, продление разрешено.
  await prisma.reservationPolicy.create({
    data: {
      pointId: point.id,
      enabled: true,
      walkUpConnectors: 0,
      feeFiat: new Prisma.Decimal(0.5),
      guaranteeFiat: new Prisma.Decimal(5),
      noShowPenaltyFiat: new Prisma.Decimal(1),
      freeCancelMinutes: 30,
      extendAllowed: true,
      extendFeeFiat: new Prisma.Decimal(0),
      currency: "EUR",
    },
  });

  bookToken = (await mintToken(driverId, { name: "e2e car", scopes: ["read", "book"] })).token;
  readToken = (await mintToken(driverId, { name: "e2e reader", scopes: ["read"] })).token;
});

test.afterAll(async () => {
  await wipe();
  await prisma.$disconnect();
});

test("токену без права «book» бронь не отдают", async () => {
  const api = await playwrightRequest.newContext({ baseURL: BASE });
  const res = await api.post("/api/v1/reservations", {
    headers: {
      Authorization: `Bearer ${readToken}`,
      "Idempotency-Key": `e2e-resapi-noscope-${Date.now()}`,
    },
    data: { connectorId, inMinutes: 20 },
  });
  expect(res.status()).toBe(401);
  await api.dispose();
});

test("бронь ставится по токену, повтор с тем же ключом не ставит вторую", async () => {
  const api = await playwrightRequest.newContext({ baseURL: BASE });
  const key = `e2e-resapi-${Date.now()}`;

  const first = await api.post("/api/v1/reservations", {
    headers: { Authorization: `Bearer ${bookToken}`, "Idempotency-Key": key },
    data: { connectorId, inMinutes: 20 },
  });
  expect(first.status()).toBe(201);
  const created = await first.json();
  expect(created.ok).toBe(true);
  // Бронь рождается сразу живой: разъём занят с этой секунды (§33).
  expect(created.reservation.status).toBe("ACTIVE");

  // §15 — тот же ключ возвращает тот же ответ, а не вторую бронь.
  const again = await api.post("/api/v1/reservations", {
    headers: { Authorization: `Bearer ${bookToken}`, "Idempotency-Key": key },
    data: { connectorId, inMinutes: 20 },
  });
  expect(again.status()).toBe(201);
  expect((await again.json()).reservation.id).toBe(created.reservation.id);
  expect(await prisma.reservation.count({ where: { userId: driverId } })).toBe(1);

  // Плата и гарантия сняты и удержаны — бронь двигает деньги.
  const wallet = await prisma.wallet.findUniqueOrThrow({ where: { id: walletId } });
  expect(Number(wallet.reservedFiat)).toBeGreaterThan(0);

  // Своя бронь видна в списке.
  const mine = await api.get("/api/v1/reservations", {
    headers: { Authorization: `Bearer ${readToken}` },
  });
  expect(mine.status()).toBe(200);
  const list = await mine.json();
  expect(list.reservations.map((r: { id: string }) => r.id)).toContain(created.reservation.id);

  // §32.4 — продление двигает край окна вперёд.
  const before = new Date(created.reservation.windowEnd).getTime();
  const extended = await api.post(`/api/v1/reservations/${created.reservation.id}/extend`, {
    headers: {
      Authorization: `Bearer ${bookToken}`,
      "Idempotency-Key": `${key}-extend`,
    },
  });
  expect(extended.status()).toBe(200);
  const after = await extended.json();
  expect(new Date(after.reservation.windowEnd).getTime()).toBeGreaterThan(before);

  // Отмена вовремя возвращает деньги и закрывает бронь.
  const cancelled = await api.delete(`/api/v1/reservations/${created.reservation.id}`, {
    headers: { Authorization: `Bearer ${bookToken}` },
  });
  expect(cancelled.status()).toBe(200);
  expect((await cancelled.json()).reservation.status).toBe("CANCELLED");

  const freed = await prisma.wallet.findUniqueOrThrow({ where: { id: walletId } });
  expect(Number(freed.reservedFiat)).toBe(0);

  await api.dispose();
});

test("чужую бронь по токену не отменить", async () => {
  const stranger = await prisma.user.create({
    data: { username: `${DRIVER.username}_x`, passwordHash: NO_PASSWORD_HASH },
  });
  const strangerToken = (
    await mintToken(stranger.id, { name: "e2e stranger", scopes: ["read", "book"] })
  ).token;

  const api = await playwrightRequest.newContext({ baseURL: BASE });
  const created = await api.post("/api/v1/reservations", {
    headers: {
      Authorization: `Bearer ${bookToken}`,
      "Idempotency-Key": `e2e-resapi-other-${Date.now()}`,
    },
    data: { connectorId, inMinutes: 20 },
  });
  expect(created.status()).toBe(201);
  const id = (await created.json()).reservation.id;

  const refused = await api.delete(`/api/v1/reservations/${id}`, {
    headers: { Authorization: `Bearer ${strangerToken}` },
  });
  expect(refused.status()).toBe(400);
  expect(await prisma.reservation.count({ where: { id, status: "ACTIVE" } })).toBe(1);

  await api.delete(`/api/v1/reservations/${id}`, {
    headers: { Authorization: `Bearer ${bookToken}` },
  });
  await api.dispose();
  await prisma.userApiToken.deleteMany({ where: { userId: stranger.id } });
  await prisma.user.delete({ where: { id: stranger.id } });
});
