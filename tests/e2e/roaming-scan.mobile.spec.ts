// Экран 4 единого ТЗ — сканер QR на чужой зарядке, в браузере.
//
// Камеры в прогоне нет, и это не помеха: ручной ввод — не костыль, а
// равноправный путь ТЗ («ручной ввод EVSE ID»), и именно он даёт проверить
// главное свойство экрана — умение отказываться.
//
// «Это не код зарядки» и «такой зарядки у нас нет» — два разных ответа
// водителю, и второй он должен получить до того, как вставит кабель.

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
const PREFIX = "rscn";

test.describe.configure({ mode: "serial" });
test.use({ baseURL: E2E_BASE_URL });

let fx: RoamingFixture;
let station: StationRows;

test.beforeAll(async () => {
  await wipeRoaming(prisma, PREFIX);
  fx = await makeRoamingBase(prisma, PREFIX);
  const tariff = await makeTariff(prisma, fx);
  station = await makeStation(prisma, fx, {
    suffix: "a",
    evses: [{ suffix: "1", connectors: [{ connectorId: "1", tariffIds: [tariff] }] }],
  });
});

test.afterAll(async () => {
  await wipeRoaming(prisma, PREFIX);
  await prisma.$disconnect();
});

test("без договора с хабом сканер открывается и говорит, чего ждёт", async ({ page }) => {
  await signInWithPassword(page, fx.driver);
  await page.goto("/en/app/roaming/scan");

  await expect(page.getByTestId("roaming-closed")).toContainText(
    "Roaming through the hub is not connected yet",
  );
  // Поле кода на месте: у станции бывает темно, и это единственный путь без камеры.
  await expect(page.getByTestId("qr-manual")).toBeVisible();
  await expect(page.getByText("For example SK*PWT*E1234")).toBeVisible();
});

test("контракт водителя отвергается разбором, а не каталогом", async ({ page }) => {
  await signInWithPassword(page, fx.driver);
  await page.goto("/en/app/roaming/scan");

  // Форма та же, буква другая: подставить контракт вместо точки — самый дорогой
  // из возможных промахов, и отказ приходит до любого запроса.
  await page.getByTestId("qr-manual").fill("SK*PWT*C1234");
  await page.getByTestId("qr-manual-submit").click();

  await expect(page.getByTestId("qr-error")).toContainText("This is not a charger code");
  await expect(page.getByTestId("roaming-scan-unknown")).toBeHidden();
});

test("годный код, которого нет в каталоге, получает свой отдельный ответ", async ({ page }) => {
  await signInWithPassword(page, fx.driver);
  await page.goto("/en/app/roaming/scan");

  await page.getByTestId("qr-manual").fill("SK*ZZZ*E999");
  await page.getByTestId("qr-manual-submit").click();

  await expect(page.getByTestId("roaming-scan-unknown")).toContainText(
    "There is no such charger in the catalogue",
  );
  // Это не «не тот код»: разбор его принял.
  await expect(page.getByTestId("qr-error")).toBeHidden();
});

test.describe("со станциями в каталоге", () => {
  test.use({ baseURL: E2E_ROAMING_BASE_URL ?? E2E_BASE_URL });
  test.skip(!E2E_ROAMING_BASE_URL, ROAMING_SKIP);

  test("слитная форма кода открывает карточку станции", async ({ page }) => {
    await signInWithPassword(page, fx.driver);
    await page.goto("/en/app/roaming/scan");

    // На корпусе код напечатан без разделителей; каталог хранит форму хаба.
    const compact = station.evseIds[0]!.replace(/\*/g, "");
    await page.getByTestId("qr-manual").fill(compact);
    await page.getByTestId("qr-manual-submit").click();

    await expect(page).toHaveURL(new RegExp(`/en/app/roaming/l/${station.id}$`));
    await expect(page.getByRole("heading", { name: `E2E ${PREFIX} station a` })).toBeVisible();
  });

  test("годный код чужой сети по-прежнему получает «такой зарядки у нас нет»", async ({ page }) => {
    await signInWithPassword(page, fx.driver);
    await page.goto("/en/app/roaming/scan");

    await page.getByTestId("qr-manual").fill("SK*ZZZ*E999");
    await page.getByTestId("qr-manual-submit").click();

    await expect(page.getByTestId("roaming-scan-unknown")).toContainText(
      "There is no such charger in the catalogue",
    );
  });
});
