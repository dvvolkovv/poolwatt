// §6, §9 в телефоне — биржа как её встречает человек с телефона: плитка в
// хабе, книга заявок зоны, своя заявка на интервал вперёд и её отзыв.
// Просьба владельца 2026-12-06: «добавь раздел „Биржа“ в мобильное
// приложение»; до этого торговать можно было только в браузере.

import { test, expect } from "@playwright/test";
import { signInWithPassword } from "./login";
import { overflow } from "./overflow";
import { Prisma } from "@prisma/client";
import bcrypt from "bcryptjs";
import { FIXTURE_PASSWORD, NO_PASSWORD_HASH, e2ePrisma } from "./env";

const prisma = e2ePrisma();

const USER = { username: "e2e_mobile_exchange", password: FIXTURE_PASSWORD };
const ZONE_CODE = "E2EMOBEXCH";
const INTERVAL_MINUTES = 60;

let userId: string;
let zoneId: string;
let walletId: string;

test.describe.configure({ mode: "serial" });

async function wipe() {
  await prisma.trade.deleteMany({ where: { zone: { code: ZONE_CODE } } });
  await prisma.order.deleteMany({ where: { zone: { code: ZONE_CODE } } });
  await prisma.energyToken.deleteMany({ where: { zone: { code: ZONE_CODE } } });
  await prisma.wallet.deleteMany({ where: { zone: { code: ZONE_CODE } } });
  await prisma.gridZone.deleteMany({ where: { code: ZONE_CODE } });
}

/** Интервал через две клетки от текущего — всегда в будущем. */
function futureInterval(): Date {
  const ms = INTERVAL_MINUTES * 60 * 1000;
  return new Date(Math.floor(Date.now() / ms) * ms + 2 * ms);
}

test.beforeAll(async () => {
  await wipe();

  const user = await prisma.user.upsert({
    where: { username: USER.username },
    update: { passwordHash: await bcrypt.hash(USER.password, 10) },
    create: { username: USER.username, passwordHash: await bcrypt.hash(USER.password, 10) },
  });
  userId = user.id;

  const zone = await prisma.gridZone.create({
    data: {
      code: ZONE_CODE,
      country: "SK",
      name: "E2E mobile exchange zone",
      currency: "EUR",
      intervalMinutes: INTERVAL_MINUTES,
      corridorPct: new Prisma.Decimal(40),
      spotPrice: new Prisma.Decimal(0.2),
      spotPriceAt: new Date(),
    },
  });
  zoneId = zone.id;

  const wallet = await prisma.wallet.create({
    data: {
      ownerUserId: userId,
      zoneId,
      currency: "EUR",
      kwhBalance: new Prisma.Decimal(0),
      fiatBalance: new Prisma.Decimal(100),
    },
  });
  walletId = wallet.id;
});

test.afterAll(async () => {
  await wipe();
  await prisma.user.deleteMany({ where: { username: { startsWith: USER.username } } });
  await prisma.$disconnect();
});

// С 2026-12-06 биржа — вкладка нижней панели, а не плитка хаба: макет
// оставил внизу три места, и торговля одно из них.
test("вкладка ведёт на биржу, и нижняя панель с неё не исчезает", async ({ page }) => {
  await signInWithPassword(page, USER, "ru");
  await page.goto("/ru/app");

  const tab = page.locator("[data-tab=exchange]");
  await expect(tab).toBeVisible();
  await tab.click();

  await expect(page).toHaveURL(/\/ru\/app\/exchange$/);
  await expect(page.getByTestId("exchange-figures")).toBeVisible();
  // Экран живёт внутри оболочки §22: три вкладки на месте, а шапки сайта с
  // гамбургером нет — её глотает ChromeGate.
  await expect(page.locator("[data-tab]")).toHaveCount(3);
  await expect(page.getByTestId("site-menu-button")).toHaveCount(0);
});

test("книга заявок зоны видна, и её уровни — настоящие", async ({ page }) => {
  // Чужая заявка в книге: своя сторона должна показать уровень и объём.
  const other = await prisma.user.upsert({
    where: { username: `${USER.username}_maker` },
    update: {},
    create: { username: `${USER.username}_maker`, passwordHash: NO_PASSWORD_HASH },
  });
  const otherWallet = await prisma.wallet.create({
    data: {
      ownerUserId: other.id,
      zoneId,
      currency: "EUR",
      kwhBalance: new Prisma.Decimal(50),
      fiatBalance: new Prisma.Decimal(0),
    },
  });
  const ask = await prisma.order.create({
    data: {
      walletId: otherWallet.id,
      zoneId,
      side: "SELL",
      type: "LIMIT",
      intervalStart: futureInterval(),
      amountKwh: new Prisma.Decimal(7),
      limitPrice: new Prisma.Decimal(0.2100),
    },
  });

  await signInWithPassword(page, USER, "ru");
  await page.goto(
    `/ru/app/exchange?zone=${ZONE_CODE}&interval=${futureInterval().toISOString()}`,
  );

  const asks = page.getByTestId("book-asks");
  await expect(asks).toContainText("0.2100");
  await expect(asks).toContainText("7.000");

  await prisma.order.delete({ where: { id: ask.id } });
  await prisma.wallet.delete({ where: { id: otherWallet.id } });
  await prisma.user.delete({ where: { id: other.id } });
});

test("заявка на интервал вперёд выставляется с телефона и отзывается", async ({ page }) => {
  const target = futureInterval();

  await signInWithPassword(page, USER, "ru");
  await page.goto(`/ru/app/exchange?zone=${ZONE_CODE}`);

  // Клетка лестницы — та же, что на мониторе, но ведёт внутрь оболочки.
  const cell = page.getByTestId(`interval-${target.toISOString()}`);
  await expect(cell).toBeVisible();
  await cell.click();
  await expect(page).toHaveURL(/\/ru\/app\/exchange\?/);
  await expect
    .poll(() => new URL(page.url()).searchParams.get("interval"))
    .toBe(target.toISOString());

  await page.getByPlaceholder("100.000").fill("10");
  await page.getByPlaceholder("0.2000").fill("0.2000");
  await page.locator('form button[type="submit"]').first().click();

  // Заявка видна в своём списке на том же экране — ждём её там, а не в базе:
  // человек тоже узнаёт о ней из списка.
  const mine = page.getByTestId("my-orders");
  await expect(mine).toContainText("10.000");

  // Деньги держатся под лежащей заявкой (§12 «резерв средств»).
  const order = await prisma.order.findFirstOrThrow({
    where: { walletId, status: "NEW" },
    orderBy: { createdAt: "desc" },
  });
  expect(order.intervalStart?.toISOString()).toBe(target.toISOString());
  expect(Number(order.reservedFiat)).toBeGreaterThan(0);

  const held = await prisma.wallet.findUniqueOrThrow({ where: { id: walletId } });
  expect(Number(held.reservedFiat)).toBe(Number(order.reservedFiat));

  // Отзыв до начала поставки освобождает резерв.
  page.once("dialog", (d) => d.accept());
  await mine.getByRole("button").first().click();
  await expect(mine).toContainText("CANCELLED");

  const freed = await prisma.wallet.findUniqueOrThrow({ where: { id: walletId } });
  expect(Number(freed.reservedFiat)).toBe(0);
});

// Правило владельца для телефона: ничто не ездит ни вправо, ни влево. У
// биржи это легко нарушить — книга заявок, лестница интервалов и форма
// заявки пришли с монитора.
for (const width of [360, 412]) {
  test(`на экране ${width} с биржи ничто не вылезает за край`, async ({ page }) => {
    await page.setViewportSize({ width, height: 740 });
    await signInWithPassword(page, USER, "ru");
    await page.goto(`/ru/app/exchange?zone=${ZONE_CODE}`);
    await expect(page.getByTestId("exchange-figures")).toBeVisible();
    const { out, who } = await overflow(page);
    expect(out, `за край вылезает ${who}`).toBeLessThanOrEqual(1);
  });
}

// §20 обещает гостю «карта зарядных станций, цены». Цена кВт·ч — это книга
// заявок зоны, и до 2026-12-06 гостя с экрана биржи просто выгоняли на вход.
test("гость видит цены и книгу, но заявку подать не может", async ({ page }) => {
  await page.goto("/ru/app/exchange");

  await expect(page).toHaveURL(/\/ru\/app\/exchange$/);
  await expect(page.getByTestId("exchange-zones")).toBeVisible();
  await expect(page.getByTestId("exchange-figures")).toBeVisible();
  await expect(page.getByTestId("book-asks")).toBeVisible();
  // Своей заявки у гостя нет — на её месте дверь во вход.
  await expect(page.getByTestId("exchange-signin")).toBeVisible();
  await expect(page.locator('form button[type="submit"]')).toHaveCount(0);
  await expect(page.getByTestId("my-orders")).toHaveCount(0);
});

test("клетка полосы зон уводит на ту же биржу с другой зоной", async ({ page }) => {
  await signInWithPassword(page, USER, "ru");
  await page.goto("/ru/app/exchange");

  const cell = page.locator(`[data-zone=${ZONE_CODE}]`).first();
  await expect(cell).toBeVisible();
  await cell.click();
  await expect(page).toHaveURL(new RegExp(`zone=${ZONE_CODE}`));
  await expect(page.getByTestId("exchange-figures")).toBeVisible();
});

// Правило макета: закрытая возможность остаётся плиткой и говорит, чего ждёт.
test("листинг компаний стоит немыми плитками, а не обещанием экрана", async ({
  page,
}) => {
  await signInWithPassword(page, USER, "ru");
  await page.goto("/ru/app/exchange");

  const networks = page.getByTestId("tile-networks");
  await expect(networks).toBeVisible();
  await expect(networks).toHaveAttribute("aria-disabled", "true");
  await expect(page.getByTestId("tile-producers")).toBeVisible();
});
