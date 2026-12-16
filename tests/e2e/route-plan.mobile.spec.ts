// §32.1 — «станции по пути с учётом введённого запаса хода» на живой сборке.
//
// Два настоящих пункта на пути из Братиславы в Вену: один в двадцати
// километрах, другой в пятидесяти. С запасом в тридцать километров дальний
// должен быть помечен недостижимым, а ближний — тем самым, до которого ещё
// доедешь.

import { test, expect } from "@playwright/test";
import { Prisma } from "@prisma/client";
import bcrypt from "bcryptjs";
import { signInWithPassword } from "./login";
import { FIXTURE_PASSWORD, e2ePrisma } from "./env";

const prisma = e2ePrisma();

const DRIVER = { username: "e2e_route_driver", password: FIXTURE_PASSWORD };
const SLUG = "e2e-route-network";
const NEAR = "E2E Route Near";
const FAR = "E2E Route Far";

let operatorId: string;

test.describe.configure({ mode: "serial" });

async function wipe() {
  const operator = await prisma.chargerOperator.findUnique({ where: { slug: SLUG } });
  if (operator) {
    await prisma.pointTariff.deleteMany({ where: { point: { operatorId: operator.id } } });
    await prisma.pointConnector.deleteMany({ where: { point: { operatorId: operator.id } } });
    await prisma.acceptancePoint.deleteMany({ where: { operatorId: operator.id } });
    await prisma.chargerOperator.delete({ where: { id: operator.id } });
  }
}

test.beforeAll(async () => {
  await wipe();
  const hash = await bcrypt.hash(DRIVER.password, 10);
  await prisma.user.upsert({
    where: { username: DRIVER.username },
    update: { passwordHash: hash },
    create: { username: DRIVER.username, passwordHash: hash },
  });

  operatorId = (
    await prisma.chargerOperator.create({
      data: { slug: SLUG, displayName: "E2E Route Network" },
    })
  ).id;

  // Братислава (48.15, 17.11) → Вена (48.21, 16.37). Пункты на этой прямой.
  for (const [name, lat, lng] of [
    [NEAR, 48.167, 16.84],
    [FAR, 48.2, 16.45],
  ] as [string, number, number][]) {
    const point = await prisma.acceptancePoint.create({
      data: {
        operatorId,
        name,
        type: "CHARGING_STATION",
        status: "PUBLISHED",
        visibility: "PUBLIC",
        latitude: lat,
        longitude: lng,
        country: "AT",
        city: "On the way",
        energySource: "SOLAR",
        open24: true,
      },
    });
    await prisma.pointTariff.create({
      data: {
        pointId: point.id,
        priceFiat: new Prisma.Decimal(0.35),
        currency: "EUR",
      },
    });
    await prisma.pointConnector.create({
      data: {
        pointId: point.id,
        type: "TYPE2",
        powerKw: new Prisma.Decimal(22),
        quantity: 2,
        status: "FREE",
      },
    });
  }
});

test.afterAll(async () => {
  await wipe();
  await prisma.user.deleteMany({ where: { username: DRIVER.username } });
  await prisma.$disconnect();
});

test("доска «найти» ведёт на экран маршрута", async ({ page }) => {
  await signInWithPassword(page, DRIVER);
  await page.goto("/en/app/charge");
  await page.locator('[data-section="routePlan"]').click();
  await expect(page).toHaveURL(/\/app\/route/);
  await expect(page.getByTestId("route-planner")).toBeVisible();
});

test("запас хода решает, до какого пункта по пути ещё доедешь", async ({ page }) => {
  await signInWithPassword(page, DRIVER);
  await page.goto("/en/app/route");

  await page.fill('input[name="from"]', "48.15, 17.11");
  await page.fill('input[name="to"]', "48.21, 16.37");
  await page.fill('input[name="rangeKm"]', "30");
  await page.getByRole("button", { name: /find stations/i }).click();

  const result = page.getByTestId("route-result");
  await expect(result).toBeVisible();
  // Весь путь — около 55 км, запас 30: без остановки не доехать.
  await expect(result.getByText(/not make it in one go/i)).toBeVisible();

  const near = result.locator("li", { hasText: NEAR });
  const far = result.locator("li", { hasText: FAR });
  await expect(near).toHaveAttribute("data-reachable", "true");
  await expect(far).toHaveAttribute("data-reachable", "false");
  await expect(near.getByText(/farthest you can reach/i)).toBeVisible();

  // Карточка пункта открывается с того же экрана — там и бронь §32.3.
  await near.getByRole("link").click();
  await expect(page).toHaveURL(/\/app\/map\?open=/);
});

test("метод §35 отвечает тем же планом", async ({ page }) => {
  await signInWithPassword(page, DRIVER);
  const answer = await page.request.post("/api/v1/routes/plan", {
    data: {
      from: { lat: 48.15, lng: 17.11 },
      to: { lat: 48.21, lng: 16.37 },
      rangeKm: 30,
      connector: "TYPE2",
    },
  });
  expect(answer.status()).toBe(200);
  const body = await answer.json();
  expect(body.straightLine).toBe(true);
  expect(body.needsStop).toBe(true);
  const names = body.stops.map((s: { name: string }) => s.name);
  expect(names).toContain(NEAR);
  expect(names).toContain(FAR);
  expect(body.stops.find((s: { name: string }) => s.name === FAR).reachable).toBe(false);
});
