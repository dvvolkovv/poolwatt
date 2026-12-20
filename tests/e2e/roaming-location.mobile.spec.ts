// Экран 3 единого ТЗ — карточка чужой станции, в браузере.
//
// Два правила ТЗ видны прямо на странице, и ради них этот файл и написан:
// энергию поставляет оператор, а Poolwatt — посредник (это сказано словами, а
// не выведено из логотипа), и разъём без тарифа помечен, а старт на нём не
// предлагается вовсе.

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
const PREFIX = "rloc";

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
    evses: [
      {
        // Статус пятнадцатиминутной давности: возраст — величина, и экран
        // обязан его назвать.
        suffix: "1",
        status: "AVAILABLE",
        statusAt: new Date(Date.now() - 15 * 60_000),
        connectors: [{ connectorId: "1", tariffIds: [tariff] }],
      },
      {
        // Оператор не сказал о статусе ничего и не прислал тариф: двух этих
        // состояний экран не имеет права сглаживать.
        suffix: "2",
        status: "UNKNOWN",
        statusAt: null,
        connectors: [{ connectorId: "1", tariffIds: [] }],
      },
    ],
  });
});

test.afterAll(async () => {
  await wipeRoaming(prisma, PREFIX);
  await prisma.$disconnect();
});

test("без договора с хабом карточки нет — ни настоящей, ни выдуманной", async ({ page }) => {
  await signInWithPassword(page, fx.driver);

  const real = await page.goto(`/en/app/roaming/l/${station.id}`);
  expect(real?.status()).toBe(404);

  const made = await page.goto("/en/app/roaming/l/not-a-station");
  expect(made?.status()).toBe(404);
});

test.describe("со станциями в каталоге", () => {
  test.use({ baseURL: E2E_ROAMING_BASE_URL ?? E2E_BASE_URL });
  test.skip(!E2E_ROAMING_BASE_URL, ROAMING_SKIP);

  test("карточка называет станцию, оператора и посредника", async ({ page }) => {
    await signInWithPassword(page, fx.driver);
    const res = await page.goto(`/en/app/roaming/l/${station.id}`);
    expect(res?.status()).toBe(200);

    await expect(page.getByRole("heading", { name: `E2E ${PREFIX} station a` })).toBeVisible();
    await expect(page.getByText("E2E street a, 81101, Bratislava")).toBeVisible();
    await expect(page.getByText(`Energy is supplied by E2E ${PREFIX} Network`)).toBeVisible();
    await expect(page.getByText("Poolwatt is the intermediary")).toBeVisible();
    await expect(page.getByText("Opening hours: 24/7")).toBeVisible();
  });

  test("разъём с ценой ведёт на подтверждение старта, разъём без тарифа — никуда", async ({
    page,
  }) => {
    await signInWithPassword(page, fx.driver);
    await page.goto(`/en/app/roaming/l/${station.id}`);

    const priced = page.getByRole("link", { name: "from 0.45 EUR / kWh" });
    await expect(priced).toBeVisible();
    await expect(priced).toHaveAttribute(
      "href",
      `/en/app/roaming/start?evse=${encodeURIComponent(station.evseIds[0]!)}&connector=1`,
    );

    // Станция без тарифа: помечена, но стартовать на ней нечем.
    await expect(
      page.getByText("The operator did not send a price — charging here is not possible"),
    ).toBeVisible();
    // Ссылка на старт в каталоге ровно одна — у разъёма с ценой.
    await expect(page.locator('a[href*="/app/roaming/start"]')).toHaveCount(1);

    await priced.click();
    await expect(page).toHaveURL(/\/app\/roaming\/start\?evse=/);
  });

  test("возраст статуса написан величиной, а молчание оператора — словами", async ({ page }) => {
    await signInWithPassword(page, fx.driver);
    await page.goto(`/en/app/roaming/l/${station.id}`);

    await expect(page.getByText("updated 15 min ago")).toBeVisible();
    await expect(page.getByText("The operator has not reported the status")).toBeVisible();
    // Статуса не было вовсе — «свободна» из этого не следует.
    await expect(page.getByText("Available")).toBeVisible();
    await expect(page.getByText("Unknown", { exact: true })).toBeVisible();
  });
});
