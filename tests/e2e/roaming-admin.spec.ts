// Мониторинг шлюза eMSP и админка сверки роуминга — задачи 1.2.5 и 1.2.6.
//
// Проверяется то, ради чего страницы и сделаны: оператор видит состояние шлюза
// без ssh и разбирает расхождение по сеансу. Отдельно — честные пустые
// состояния: при закрытом гейте страница пишет «обменов не было», а не рисует
// зелёный, и пустая сверка объясняет, чего ей не хватает.

import { test, expect } from "@playwright/test";
import { Prisma } from "@prisma/client";
import bcrypt from "bcryptjs";

import { FIXTURE_PASSWORD, e2ePrisma } from "./env";
import { signInWithPassword } from "./login";

const prisma = e2ePrisma();

const OPERATOR = { username: "e2e_emsp_operator", password: FIXTURE_PASSWORD };
const DRIVER = "e2e_emsp_driver";
const HUB = "hubject";
const PREFIX = "e2e_emsp_";
const CDR_ID = `${PREFIX}CDR-1`;
const PERIOD_START = new Date("2026-11-02T00:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

let periodId: string;

test.describe.configure({ mode: "serial" });

async function wipe() {
  await prisma.roamingReconciliation.deleteMany({
    where: { hubId: HUB, note: { startsWith: PREFIX } },
  });
  await prisma.roamingHold.deleteMany({ where: { idempotencyKey: { startsWith: PREFIX } } });
  await prisma.roamingCdr.deleteMany({ where: { hubId: HUB, cdrId: { startsWith: PREFIX } } });
  await prisma.roamingSession.deleteMany({
    where: { hubId: HUB, sessionId: { startsWith: PREFIX } },
  });
  await prisma.roamingParty.deleteMany({ where: { hubId: HUB, partyId: { startsWith: PREFIX } } });
  await prisma.hubMessage.deleteMany({ where: { correlationId: { startsWith: PREFIX } } });
  await prisma.user.deleteMany({ where: { username: DRIVER } });
}

test.beforeAll(async () => {
  await wipe();
  const hash = await bcrypt.hash(OPERATOR.password, 10);
  await prisma.user.upsert({
    where: { username: OPERATOR.username },
    update: { passwordHash: hash, role: "ADMIN" },
    create: { username: OPERATOR.username, passwordHash: hash, role: "ADMIN" },
  });

  const driver = await prisma.user.create({
    data: { username: DRIVER, passwordHash: hash },
  });
  const party = await prisma.roamingParty.create({
    data: { hubId: HUB, partyId: `${PREFIX}cpo`, countryCode: "SK", role: "CPO", name: "E2E Drive" },
  });
  const session = await prisma.roamingSession.create({
    data: {
      hubId: HUB,
      sessionId: `${PREFIX}sess`,
      evseId: "SK*E2E*E1",
      userId: driver.id,
      partyRowId: party.id,
      status: "COMPLETED",
      endedAt: new Date(PERIOD_START.getTime() + 3600_000),
    },
  });
  await prisma.roamingCdr.create({
    data: {
      hubId: HUB,
      cdrId: CDR_ID,
      sessionRowId: session.id,
      evseId: "SK*E2E*E1",
      currency: "EUR",
      totalEnergyKwh: new Prisma.Decimal("24.000"),
      totalTimeSec: 3600,
      cpoTotal: new Prisma.Decimal("17.20"),
      periods: [],
      startedAt: PERIOD_START,
      endedAt: new Date(PERIOD_START.getTime() + 3600_000),
    },
  });
  await prisma.roamingHold.create({
    data: {
      sessionRowId: session.id,
      userId: driver.id,
      idempotencyKey: `${PREFIX}hold`,
      status: "CAPTURED",
      amount: new Prisma.Decimal("25.00"),
      cdrId: CDR_ID,
      capturedAmount: new Prisma.Decimal("22.80"),
      capturedAt: new Date(PERIOD_START.getTime() + 3700_000),
    },
  });

  // Период с двумя расхождениями: у одного есть сеанс, у другого нет вовсе.
  // Кладётся прямо в базу, а не прогоняется через форму: прогон требует
  // открытого гейта роуминга, которого на прогоне нет и быть не должно.
  const period = await prisma.roamingReconciliation.create({
    data: {
      hubId: HUB,
      kind: "DAILY_CDR",
      periodStart: PERIOD_START,
      periodEnd: new Date(PERIOD_START.getTime() + DAY),
      status: "MISMATCHED",
      ourCount: 1,
      ourTotal: new Prisma.Decimal("17.20"),
      theirCount: 2,
      theirTotal: new Prisma.Decimal("25.30"),
      diffCount: 2,
      diffTotal: new Prisma.Decimal("10.90"),
      marginTotal: new Prisma.Decimal("5.60"),
      note: `${PREFIX}период`,
      items: {
        create: [
          {
            cdrId: CDR_ID,
            kind: "AMOUNT_DIFF",
            ourTotal: new Prisma.Decimal("17.20"),
            theirTotal: new Prisma.Decimal("15.80"),
          },
          {
            cdrId: `${PREFIX}CDR-ЧУЖАЯ`,
            kind: "MISSING_OURS",
            theirTotal: new Prisma.Decimal("9.50"),
          },
        ],
      },
    },
  });
  periodId = period.id;
});

test.afterAll(async () => {
  await wipe();
  await prisma.user.deleteMany({ where: { username: OPERATOR.username } });
  await prisma.$disconnect();
});

test("оператор видит состояние шлюза, а не зелёный при закрытом гейте", async ({ page }) => {
  await signInWithPassword(page, OPERATOR);
  await page.goto("/en/admin/emsp");

  await expect(page.getByRole("heading", { level: 1, name: "eMSP gateway" })).toBeVisible();
  // Гейт на прогоне закрыт, обменов нет — и страница говорит именно это.
  await expect(page.getByTestId("emsp-gate")).toContainText("closed");
  await expect(page.getByTestId("emsp-failures-empty")).toBeVisible();
  await expect(page.getByTestId("emsp-commands-empty")).toBeVisible();

  // Возраст четырёх выгрузок напечатан всегда — и «никогда» это тоже возраст.
  await expect(page.getByTestId("emsp-freshness")).toContainText("pullEvseData");
  await expect(page.getByTestId("emsp-freshness")).toContainText("pullEvsePricing");

  // Строка состояния в диспетчерской ведёт сюда же.
  await page.goto("/en/admin");
  await expect(page.getByTestId("admin-gateway-line")).toContainText("gate is closed");
});

test("оператор разбирает расхождение по сеансу и выгружает период", async ({ page }) => {
  await signInWithPassword(page, OPERATOR);
  await page.goto(`/en/admin/emsp/reconciliation?period=${periodId}`);

  const periods = page.getByTestId("recon-periods");
  await expect(periods).toContainText("2026-11-02");
  await expect(periods).toContainText("5.60");

  const items = page.getByTestId("recon-items");
  // Строка с сеансом: водитель, точка, оператор и списанное с холда.
  await expect(items).toContainText(`${PREFIX}sess`);
  await expect(items).toContainText(DRIVER);
  await expect(items).toContainText("SK*E2E*E1");
  await expect(items).toContainText("E2E Drive");
  await expect(items).toContainText("22.80");
  // Строка без сеанса подписана словами, а не пустыми ячейками.
  await expect(items).toContainText("a charge we do not know");

  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByTestId("recon-export").click(),
  ]);
  expect(download.suggestedFilename()).toBe("poolwatt-roaming-daily-cdr-2026-11-02.csv");
});

test("закрытый период подписан и больше не правится прогоном", async ({ page }) => {
  await signInWithPassword(page, OPERATOR);
  await page.goto(`/en/admin/emsp/reconciliation?period=${periodId}`);

  await page.getByTestId("recon-close").click();
  await expect(page.getByTestId("recon-periods")).toContainText("Closed at");

  const row = await prisma.roamingReconciliation.findUniqueOrThrow({ where: { id: periodId } });
  expect(row.status).toBe("CLOSED");
  expect(row.closedAt).not.toBeNull();

  // И действие осталось в журнале администраторов — это деньги.
  const logged = await prisma.adminAuditLog.findFirst({
    where: { action: "roaming.reconciliation.close", targetId: periodId },
  });
  expect(logged).not.toBeNull();
});

test("чужой в админку шлюза не попадает", async ({ page }) => {
  const outsider = { username: `${PREFIX}outsider`, password: FIXTURE_PASSWORD };
  const hash = await bcrypt.hash(outsider.password, 10);
  await prisma.user.upsert({
    where: { username: outsider.username },
    update: { passwordHash: hash, role: "USER" },
    create: { username: outsider.username, passwordHash: hash, role: "USER" },
  });

  try {
    await signInWithPassword(page, outsider);
    const response = await page.goto("/en/admin/emsp");
    expect(response?.status()).toBe(404);

    // И выгрузка тоже: адрес открывается ссылкой напрямую.
    const api = await page.request.get(
      `/api/v1/admin/roaming/reconciliation/${periodId}/export`,
    );
    expect(api.status()).toBe(403);
  } finally {
    await prisma.user.deleteMany({ where: { username: outsider.username } });
  }
});
