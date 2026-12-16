// §30 «Уведомления» — порог цены и порог заряда на живой сборке.
//
// Проверяется то, ради чего порог нужен: человек рисует линию на пульте, цена
// в зоне через неё переходит, и переход виден на том же пульте. И проверяется
// вторая половина обещания: пока цена держится по ту сторону, это одна
// новость, а не письмо каждую минуту.

import { test, expect } from "@playwright/test";
import { Prisma } from "@prisma/client";
import bcrypt from "bcryptjs";
import { signInWithPassword } from "./login";
import { evaluateRules } from "../../src/lib/alerts/rule-service";
import { FIXTURE_PASSWORD, e2ePrisma } from "./env";

const prisma = e2ePrisma();

const USER = { username: "e2e_threshold", password: FIXTURE_PASSWORD };
const ZONE_CODE = "E2ETHRESH";
const REG_NUMBER = "E2E-THRESH-0001";

let userId: string;
let zoneId: string;
let companyId: string;
let assetId: string;

test.describe.configure({ mode: "serial" });

async function wipe() {
  await prisma.alertRuleEvent.deleteMany({
    where: { rule: { user: { username: USER.username } } },
  });
  await prisma.alertRule.deleteMany({ where: { user: { username: USER.username } } });
  await prisma.asset.deleteMany({ where: { gridZone: { code: ZONE_CODE } } });
  await prisma.wallet.deleteMany({ where: { zone: { code: ZONE_CODE } } });
  await prisma.company.deleteMany({ where: { regNumber: REG_NUMBER } });
  await prisma.gridZone.deleteMany({ where: { code: ZONE_CODE } });
}

test.beforeAll(async () => {
  await wipe();
  const hash = await bcrypt.hash(USER.password, 10);
  userId = (
    await prisma.user.upsert({
      where: { username: USER.username },
      update: { passwordHash: hash },
      create: { username: USER.username, passwordHash: hash },
    })
  ).id;

  zoneId = (
    await prisma.gridZone.create({
      data: {
        code: ZONE_CODE,
        country: "SK",
        name: "E2E threshold zone",
        currency: "EUR",
        intervalMinutes: 60,
        spotPrice: new Prisma.Decimal(0.18),
        spotPriceAt: new Date(),
      },
    })
  ).id;

  companyId = (
    await prisma.company.create({
      data: {
        legalName: "E2E Threshold s.r.o.",
        country: "SK",
        regNumber: REG_NUMBER,
        type: "PRODUCER",
        kybStatus: "APPROVED",
        ownerUserId: userId,
      },
    })
  ).id;

  assetId = (
    await prisma.asset.create({
      data: {
        companyId,
        gridZoneId: zoneId,
        kind: "STORAGE",
        name: "E2E Threshold Powerbank",
        capacityKw: new Prisma.Decimal(10),
        storageKwh: new Prisma.Decimal(40),
        storedKwh: new Prisma.Decimal(20),
        status: "ACTIVE",
      },
    })
  ).id;
});

test.afterAll(async () => {
  await wipe();
  await prisma.user.deleteMany({ where: { username: USER.username } });
  await prisma.$disconnect();
});

test("порог цены: нарисовал линию, цена перешла, переход виден на пульте", async ({
  page,
}) => {
  await signInWithPassword(page, USER);
  await page.goto(`/en/me/listing/${companyId}/assets/${assetId}`);

  const block = page.getByTestId("threshold-alerts");
  await expect(block).toBeVisible();
  await expect(block.getByText("No thresholds yet.")).toBeVisible();

  await block.locator("select").selectOption("PRICE_ABOVE");
  await block.locator('input[name="threshold"]').fill("0.2500");
  await block.getByRole("button", { name: "Add" }).click();
  // Список правил, а не выпадающий список: «Zone price above» есть и там.
  await expect(block.locator("li", { hasText: "Zone price above" })).toBeVisible();

  // Цены ещё нет выше порога — переходов нет.
  expect(await evaluateRules()).toBe(0);

  await prisma.gridZone.update({
    where: { id: zoneId },
    data: { spotPrice: new Prisma.Decimal(0.31), spotPriceAt: new Date() },
  });
  expect(await evaluateRules()).toBe(1);
  // Держится — новость одна.
  expect(await evaluateRules()).toBe(0);

  await page.reload();
  await expect(page.getByTestId("threshold-alerts").getByText("crossed now")).toBeVisible();
});

test("порог заряда накопителя считается в процентах ёмкости", async ({ page }) => {
  await signInWithPassword(page, USER);
  await page.goto(`/en/me/listing/${companyId}/assets/${assetId}`);

  const block = page.getByTestId("threshold-alerts");
  await block.locator("select").selectOption("SOC_ABOVE");
  await block.locator('input[name="threshold"]').fill("90");
  await block.getByRole("button", { name: "Add" }).click();
  await expect(block.locator("li", { hasText: "Storage charged to" })).toBeVisible();

  await prisma.asset.update({
    where: { id: assetId },
    data: { storedKwh: new Prisma.Decimal(38) },
  });
  expect(await evaluateRules()).toBe(1);

  const event = await prisma.alertRuleEvent.findFirstOrThrow({
    where: { rule: { userId, kind: "SOC_ABOVE" } },
  });
  expect(Number(event.value)).toBe(95);
});

// §10 GDPR, ст. 20 — выгрузка своих данных тем же человеком, что ставил
// пороги: файл отдаётся вложением и содержит его, а не чужое.
test("свои данные скачиваются файлом и не содержат секретов", async ({ page }) => {
  await signInWithPassword(page, USER);
  const answer = await page.request.get("/api/v1/me/export");
  expect(answer.status()).toBe(200);
  expect(answer.headers()["content-disposition"]).toContain("attachment");

  const data = await answer.json();
  expect(data.account.username).toBe(USER.username);
  expect(data.about.lawfulBasis).toContain("GDPR");
  const text = JSON.stringify(data);
  expect(text).not.toContain("$2a$");
  expect(text.toLowerCase()).not.toContain("passwordhash");
});
