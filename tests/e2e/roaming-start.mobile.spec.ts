// Экран 5 единого ТЗ — подтверждение старта, в браузере.
//
// Экран живёт отказами: хаба нет, точки нет, тарифа нет, эквайринга нет — и
// каждый отказ он обязан называть своими словами, а не «что-то пошло не так».
// Пятое состояние — «считается» — появилось, когда владелец назвал размер
// наценки (19.12, базовая ставка 18 %), и этот файл — первая его проверка
// через страницу, а не через модуль.

import { test, expect } from "@playwright/test";
import { signInWithPassword } from "./login";
import { E2E_BASE_URL, E2E_ROAMING_BASE_URL, ROAMING_SKIP, e2ePrisma } from "./env";
import {
  makeRoamingBase,
  makeStation,
  makeTariff,
  wipeRoaming,
  type RoamingFixture,
  type StationRows,
} from "./roaming-driver";

const prisma = e2ePrisma();
const PREFIX = "rstr";

test.describe.configure({ mode: "serial" });
test.use({ baseURL: E2E_BASE_URL });

let fx: RoamingFixture;
let station: StationRows;

/** Адрес экрана для разъёма точки. */
function startUrl(evseId: string, connectorId: string, kwh?: number): string {
  const params = new URLSearchParams({ evse: evseId, connector: connectorId });
  if (kwh !== undefined) params.set("kwh", String(kwh));
  return `/en/app/roaming/start?${params}`;
}

test.beforeAll(async () => {
  await wipeRoaming(prisma, PREFIX);
  fx = await makeRoamingBase(prisma, PREFIX);
  // 0.45 EUR за кВт·ч и ничего больше: суммы на экране должны быть сосчитаны,
  // а не совпасть случайно.
  const tariff = await makeTariff(prisma, fx, { price: 0.45 });
  station = await makeStation(prisma, fx, {
    suffix: "a",
    evses: [
      {
        suffix: "1",
        connectors: [
          { connectorId: "1", tariffIds: [tariff] },
          // Разъём, о цене которого оператор не сказал ничего.
          { connectorId: "2", tariffIds: [] },
        ],
      },
    ],
  });
});

test.afterAll(async () => {
  await wipeRoaming(prisma, PREFIX);
  await prisma.$disconnect();
});

test("без разъёма в адресе экрана нет вовсе", async ({ page }) => {
  await signInWithPassword(page, fx.driver);
  const res = await page.goto("/en/app/roaming/start");
  expect(res?.status()).toBe(404);
});

test("без договора с хабом названа именно эта причина", async ({ page }) => {
  await signInWithPassword(page, fx.driver);
  await page.goto(startUrl(station.evseIds[0]!, "1"));

  await expect(page.getByTestId("roaming-start-closed")).toContainText(
    "Roaming through the hub is not connected yet",
  );
  // Кнопки старта нет: нечего подтверждать.
  await expect(page.getByTestId("roaming-start")).toBeHidden();
});

test.describe("со станциями в каталоге", () => {
  test.use({ baseURL: E2E_ROAMING_BASE_URL ?? E2E_BASE_URL });
  test.skip(!E2E_ROAMING_BASE_URL, ROAMING_SKIP);

  test("точки нет в каталоге — так и сказано", async ({ page }) => {
    await signInWithPassword(page, fx.driver);
    await page.goto(startUrl("XE*ZZZ*E999", "1"));

    await expect(page.getByTestId("roaming-start-closed")).toContainText(
      "There is no such charger in the catalogue",
    );
  });

  test("у разъёма нет тарифа — старт не предлагается", async ({ page }) => {
    await signInWithPassword(page, fx.driver);
    await page.goto(startUrl(station.evseIds[0]!, "2"));

    await expect(page.getByTestId("roaming-start-closed")).toContainText(
      "The operator did not send a price for this connector",
    );
    await expect(page.getByTestId("roaming-start")).toBeHidden();
  });

  test("расчёт показан по составляющим, с наценкой и удержанием", async ({ page }) => {
    await signInWithPassword(page, fx.driver);
    await page.goto(startUrl(station.evseIds[0]!, "1"));

    // Поставщик энергии — оператор, Poolwatt — посредник. Требование ТЗ к
    // интерфейсу, написанное словами.
    await expect(page.getByText(`Energy is supplied by E2E ${PREFIX} Network`)).toBeVisible();
    await expect(page.getByText("Poolwatt is the intermediary")).toBeVisible();

    // 30 кВт·ч по умолчанию × 0.45 = 13.50; базовая ставка владельца 18 % даёт
    // 2.43; итог 15.93. Числа названы нарочно: округление и порядок действий —
    // это и есть цена, которую водитель видел, когда соглашался.
    await expect(page.getByText("30 × 0.45")).toBeVisible();
    // Строка составляющей и строка «цена оператора» совпадают по сумме, пока
    // составляющая одна: берём первую, а не требуем единственности.
    await expect(page.getByText("13.50 EUR").first()).toBeVisible();
    await expect(page.getByText("2.43 EUR")).toBeVisible();
    await expect(page.getByText("15.93 EUR")).toBeVisible();

    // Удержание не имеет права недобрать: оно не меньше итога.
    await expect(page.getByText("Held on the account")).toBeVisible();
    await expect(page.getByTestId("roaming-quote-ttl")).toContainText("The price is recalculated");
  });

  test("кнопка старта неактивна, и причина названа — эквайринга нет", async ({ page }) => {
    await signInWithPassword(page, fx.driver);
    await page.goto(startUrl(station.evseIds[0]!, "1"));

    await expect(page.getByTestId("roaming-start")).toBeDisabled();
    await expect(page.getByTestId("roaming-start-closed")).toContainText(
      "Crypto acquiring is not connected",
    );
  });

  test("выбор объёма меняет и адрес, и итог", async ({ page }) => {
    await signInWithPassword(page, fx.driver);
    await page.goto(startUrl(station.evseIds[0]!, "1", 10));

    // 10 × 0.45 = 4.50, наценка 0.81, итог 5.31.
    await expect(page.getByText("4.50 EUR").first()).toBeVisible();
    await expect(page.getByText("5.31 EUR")).toBeVisible();

    await page.getByRole("link", { name: "50 kWh" }).click();
    await expect(page).toHaveURL(/kwh=50/);
    // 50 × 0.45 = 22.50, наценка 4.05, итог 26.55.
    await expect(page.getByText("22.50 EUR").first()).toBeVisible();
    await expect(page.getByText("26.55 EUR")).toBeVisible();
  });
});
