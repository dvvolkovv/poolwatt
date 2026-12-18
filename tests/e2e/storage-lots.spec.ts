// Этап 4 единого ТЗ: лоты хранилищ глазами тех, кто ими пользуется. Дом
// обещает объём из батареи на вечернее окно, сбытовая компания видит лот на
// доске и покупает его, а API без ключа не отдаёт ничего.
//
// Поставки в сценарии нет намеренно: она идёт на закрытии интервала зоны, то
// есть воркером, и ждать её в браузере нечего — её проверяют модульные тесты
// `lot-service.test.ts`.

import { test, expect } from "@playwright/test";
import bcrypt from "bcryptjs";

import { FIXTURE_PASSWORD, e2ePrisma } from "./env";
import { signInWithPassword } from "./login";

const prisma = e2ePrisma();

const SELLER = { username: "e2e_lot_seller", password: FIXTURE_PASSWORD };
const BUYER = { username: "e2e_lot_buyer", password: FIXTURE_PASSWORD };
const ZONE = "E2ELOT";
const COMPANY = "e2e-lot-company";

test.describe.configure({ mode: "serial" });

async function cleanup() {
  await prisma.storageLotDelivery.deleteMany({ where: { lot: { zone: { code: ZONE } } } });
  await prisma.storageLot.deleteMany({ where: { zone: { code: ZONE } } });
  await prisma.energyToken.deleteMany({ where: { zone: { code: ZONE } } });
  await prisma.wallet.deleteMany({ where: { zone: { code: ZONE } } });
  await prisma.asset.deleteMany({ where: { gridZone: { code: ZONE } } });
  await prisma.company.deleteMany({ where: { legalName: COMPANY } });
  await prisma.gridZone.deleteMany({ where: { code: ZONE } });
  await prisma.user.deleteMany({
    where: { username: { in: [SELLER.username, BUYER.username] } },
  });
}

test.beforeAll(async () => {
  await cleanup();
  const hash = await bcrypt.hash(FIXTURE_PASSWORD, 10);
  const seller = await prisma.user.create({
    data: { username: SELLER.username, passwordHash: hash, role: "USER" },
  });
  const buyer = await prisma.user.create({
    data: { username: BUYER.username, passwordHash: hash, role: "USER" },
  });

  const zone = await prisma.gridZone.create({
    data: {
      code: ZONE,
      country: "SK",
      name: "E2E lot zone",
      currency: "EUR",
      intervalMinutes: 60,
      spotPrice: 0.25,
      corridorPct: 90,
    },
  });
  const company = await prisma.company.create({
    data: {
      legalName: COMPANY,
      country: "SK",
      regNumber: COMPANY,
      type: "HOUSEHOLD",
      kybStatus: "APPROVED",
      ownerUserId: seller.id,
    },
  });
  await prisma.asset.create({
    data: {
      companyId: company.id,
      kind: "STORAGE",
      name: "e2e battery",
      capacityKw: 5,
      storageKwh: 20,
      storedKwh: 0,
      reserveSocPct: 20,
      gridZoneId: zone.id,
      status: "ACTIVE",
    },
  });
  // У покупателя должны быть деньги: лот резервирует стоимость целиком.
  await prisma.wallet.create({
    data: { ownerUserId: buyer.id, zoneId: zone.id, fiatBalance: 100, currency: "EUR" },
  });
});

test.afterAll(async () => {
  await cleanup();
  await prisma.$disconnect();
});

test("доска лотов открыта гостю и объясняет, чем кончается поставка", async ({ page }) => {
  await page.goto("/en/wholesale");
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Storage lots");
  await expect(page.getByText("Poolwatt wallet")).toBeVisible();
});

test("API лотов без ключа ничего не отдаёт", async ({ request }) => {
  const response = await request.get("/api/v1/storage-lots");
  expect(response.status()).toBe(401);
});

test("дом выставляет лот, сбытовая компания покупает его с доски", async ({ page }) => {
  // 1. Продавец обещает объём на завтрашний вечер.
  await signInWithPassword(page, SELLER);
  await page.goto("/en/me/lots");
  await expect(page.getByTestId("lot-form")).toBeVisible();
  await page.selectOption('select[name="fromHour"]', "18");
  await page.selectOption('select[name="toHour"]', "21");
  await page.fill('input[name="offeredKwh"]', "9");
  await page.fill('input[name="pricePerKwh"]', "0.30");
  await page.locator('form[data-testid="lot-form"] button[type="submit"]').click();
  await expect(page.getByTestId("lots-selling")).toBeVisible();

  const lot = await prisma.storageLot.findFirstOrThrow({
    where: { zone: { code: ZONE }, status: "OPEN" },
  });

  // 2. Покупатель видит лот на доске и покупает его.
  await signInWithPassword(page, BUYER);
  await page.goto("/en/wholesale");
  await expect(page.getByTestId(`lot-row-${lot.id}`)).toBeVisible();
  await page.getByTestId(`lot-buy-${lot.id}`).click();
  await expect(page.getByTestId(`lot-buy-${lot.id}`)).toHaveCount(0);

  // 3. Деньги в резерве, а не списаны: платят за поставленное.
  const sold = await prisma.storageLot.findUniqueOrThrow({ where: { id: lot.id } });
  expect(sold.status).toBe("SOLD");
  expect(Number(sold.reservedFiat)).toBeCloseTo(2.7, 2);

  const wallet = await prisma.wallet.findFirstOrThrow({
    where: { owner: { username: BUYER.username }, zone: { code: ZONE } },
  });
  expect(Number(wallet.reservedFiat)).toBeCloseTo(2.7, 2);
  expect(Number(wallet.fiatBalance)).toBeCloseTo(100, 2);

  // 4. Купленный лот виден покупателю в его кабинете.
  await page.goto("/en/me/lots");
  await expect(page.getByTestId("lots-buying")).toBeVisible();
});
