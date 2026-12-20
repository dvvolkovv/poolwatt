// Экран 7 единого ТЗ — итог и чек роуминговой зарядки, в браузере.
//
// Чека нет, пока не пришла итоговая запись оператора: до неё списывать не с
// чего и писать нечего. Это первое, что проверяется, — пустой бланк был бы
// хуже честного «итога ещё нет».
//
// Остальное — то, по чему разбирают спор о деньгах: разбивка расчёта, наценка
// отдельной строкой, НДС только переданный оператором, страна НДС — страна
// станции, время — в её поясе, «списано» и «возвращено» пусты, пока нет
// эквайринга.

import { test, expect } from "@playwright/test";
import { signInWithPassword } from "./login";
import { E2E_BASE_URL, e2ePrisma } from "./env";
import {
  makeCdr,
  makeRoamingBase,
  makeSession,
  makeStation,
  wipeRoaming,
  type RoamingFixture,
} from "./roaming-driver";

const prisma = e2ePrisma();
const PREFIX = "rrcp";

test.describe.configure({ mode: "serial" });
test.use({ baseURL: E2E_BASE_URL });

let fx: RoamingFixture;
let settled: { id: string };
let waiting: { id: string };
let foreign: { id: string };
let cdrId: string;

test.beforeAll(async () => {
  await wipeRoaming(prisma, PREFIX);
  fx = await makeRoamingBase(prisma, PREFIX);
  // Станция в чужом поясе: дата пражского сеанса и дата того же сеанса в UTC
  // расходятся, и чек обязан быть в поясе станции.
  const station = await makeStation(prisma, fx, {
    suffix: "a",
    timeZone: "Europe/Prague",
    evses: [{ suffix: "1", connectors: [{ connectorId: "1" }] }],
  });

  settled = await makeSession(prisma, fx, {
    suffix: "settled",
    status: "SETTLED",
    evseId: station.evseIds[0],
    evseRowId: station.evseRowIds[0],
    holdAmount: 20,
    quote: { markupTotal: 1.8, total: 11.8 },
  });
  ({ cdrId } = await makeCdr(prisma, fx, {
    suffix: "a",
    sessionRowId: settled.id,
    evseId: station.evseIds[0]!,
    energyKwh: 22.5,
    cpoTotal: 10,
    vatAmount: 2,
  }));

  waiting = await makeSession(prisma, fx, {
    suffix: "waiting",
    status: "COMPLETED",
    evseId: station.evseIds[0],
    evseRowId: station.evseRowIds[0],
  });

  foreign = await makeSession(prisma, fx, {
    suffix: "foreign",
    userId: fx.other.id,
    status: "SETTLED",
    evseId: station.evseIds[0],
    evseRowId: station.evseRowIds[0],
  });
  await makeCdr(prisma, fx, {
    suffix: "b",
    sessionRowId: foreign.id,
    evseId: station.evseIds[0]!,
  });
});

test.afterAll(async () => {
  await wipeRoaming(prisma, PREFIX);
  await prisma.$disconnect();
});

test("итога нет — так и сказано, а бланк не рисуется", async ({ page }) => {
  await signInWithPassword(page, fx.driver);
  await page.goto(`/en/app/roaming/s/${waiting.id}/receipt`);

  await expect(page.getByTestId("roaming-no-receipt")).toContainText(
    "There is no final record from the operator yet",
  );
  await expect(page.getByTestId("roaming-receipt")).toBeHidden();
});

test("чужой чек не существует", async ({ page }) => {
  await signInWithPassword(page, fx.driver);
  const res = await page.goto(`/en/app/roaming/s/${foreign.id}/receipt`);
  expect(res?.status()).toBe(404);
});

test("чек называет оператора, разбивку, наценку, НДС и удержание", async ({ page }) => {
  await signInWithPassword(page, fx.driver);
  await page.goto(`/en/app/roaming/s/${settled.id}/receipt`);

  const receipt = page.getByTestId("roaming-receipt");
  await expect(receipt).toBeVisible();

  // Поставщик энергии — оператор станции; Poolwatt — посредник.
  await expect(receipt).toContainText(`Energy is supplied by E2E ${PREFIX} Network`);
  await expect(receipt).toContainText("Poolwatt is the intermediary");

  await expect(receipt).toContainText("22.500 kWh");
  await expect(receipt).toContainText("1 h 5 min");

  // Разбивка — единственное, по чему разбирают спор: итог без оснований был бы
  // предложением поверить на слово.
  await expect(receipt).toContainText("22.5 × 0.45");
  await expect(receipt).toContainText("Operator price");
  await expect(receipt).toContainText("10.00 EUR");
  // Наценка Poolwatt — отдельной строкой, а не внутри цены оператора.
  await expect(receipt).toContainText("1.80 EUR");
  await expect(receipt).toContainText("11.80 EUR");

  // НДС — только переданный оператором, страна НДС — страна станции.
  await expect(receipt).toContainText("VAT (SK)");
  await expect(receipt).toContainText("2.00 EUR");

  await expect(receipt).toContainText("20.00 EUR");
  // «Списано» и «возвращено» пусты, пока нет эквайринга: пустое поле честнее
  // придуманной суммы.
  await expect(receipt.getByText("not yet known")).toHaveCount(2);
  await expect(receipt).toContainText(cdrId);
});

test("время в чеке — в поясе станции", async ({ page }) => {
  await signInWithPassword(page, fx.driver);
  await page.goto(`/en/app/roaming/s/${settled.id}/receipt`);

  // Сеанс с 09:00 до 10:05 UTC; в Праге зимой это 10:00 и 11:05.
  const receipt = page.getByTestId("roaming-receipt");
  await expect(receipt).toContainText("10:00");
  await expect(receipt).toContainText("11:05");
});

test("печатный вид — тот же чек, а не второй", async ({ page }) => {
  // Печать в прогоне не нужна: проверяется лист, а не диалог браузера.
  await page.addInitScript(() => {
    window.print = () => undefined;
  });
  await signInWithPassword(page, fx.driver);

  await page.goto(`/en/app/roaming/s/${settled.id}/receipt`);
  const print = page.getByRole("link", { name: "Print" });
  await expect(print).toHaveAttribute(
    "href",
    `/en/app/roaming/s/${settled.id}/receipt/print`,
  );

  await page.goto(`/en/app/roaming/s/${settled.id}/receipt/print`);
  const printed = page.getByTestId("roaming-receipt");
  await expect(printed).toContainText("22.500 kWh");
  await expect(printed).toContainText("11.80 EUR");
  await expect(printed).toContainText(cdrId);
});

test("спор о сумме заводится один раз и виден на чеке", async ({ page }) => {
  await signInWithPassword(page, fx.driver);
  await page.goto(`/en/app/roaming/s/${settled.id}/receipt`);

  await page.getByTestId("roaming-dispute-open").click();
  await page.getByLabel("What is wrong with the amount").fill("E2E: the amount is too high");
  await page.getByTestId("roaming-dispute-submit").click();

  // Номер итоговой записи берёт сервер из сеанса, а не из формы.
  await expect(page.getByTestId("roaming-dispute-sent")).toContainText(cdrId);

  const disputes = await prisma.roamingDispute.findMany({
    where: { sessionRowId: settled.id },
  });
  expect(disputes).toHaveLength(1);
  expect(disputes[0]!.cdrId).toBe(cdrId);
  expect(disputes[0]!.status).toBe("OPEN");

  const audit = await prisma.auditLog.findFirst({
    where: { entity: "RoamingDispute", entityId: disputes[0]!.id, action: "roaming.dispute.opened" },
  });
  expect(audit).not.toBeNull();

  // Второй раз спорить не о чем: вместо формы — состояние спора.
  await page.reload();
  await expect(page.getByTestId("roaming-dispute-status")).toContainText("The dispute is open");
  await expect(page.getByTestId("roaming-dispute-open")).toBeHidden();
});
