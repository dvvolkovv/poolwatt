// Терминал станции на живой сборке — раздел 9 поручения 2026-12-15.
//
// Один тест на два мира, и ветка выбирается тем, что сборка нарисовала:
//
//   * гейт закрыт (так на боевой сборке, пока владелец его не открыл) —
//     персонал видит честное «оплата PLWT ещё не подключена» и ни одной
//     кнопки, которая обещала бы несуществующее;
//   * гейт открыт — терминал создаёт сессию, показывает QR и код, а дальше
//     путь awaiting → hold → sim-meter → captured → stop → settled проходится
//     служебными вызовами с локальным токеном, и в конце открывается чек.
//
// Вторая ветка идёт репетицией: `PUBLIC_BASE_URL`, `PLWT_E2E_DB` и
// `PLWT_ORACLE_TOKEN` указывают на отдельный процесс сборки и отдельную базу,
// потому что гейт на боевом открывает только владелец.
//
// Дополнение к поручению от 2026-12-16, пункт 2. Ни одна из трёх строк ниже не
// имеет значения по умолчанию, и прогон без них пропускается. Причина в том,
// что тест заводит свою учётку на той базе, на которую смотрит сборка: с
// умолчанием «боевой сайт и боевая база» он на время прогона создавал на
// поолватт.ком живого сотрудника с паролем из публичного репозитория. Теперь и
// адрес сборки, и база, и пароль называются снаружи — а значит, назвать боевые
// можно только намеренно.

import { test, expect, request as playwrightRequest } from "@playwright/test";
import { signInWithPassword } from "./login";
import { PrismaClient, Prisma } from "@prisma/client";
import bcrypt from "bcryptjs";

/** Пароль фикстуры. Нет его — нет и прогона; в коде его быть не должно. */
const STAFF_PASSWORD = process.env.E2E_PLWT_PASSWORD;
/** Отдельная база репетиции и отдельный процесс сборки. */
const E2E_DB = process.env.PLWT_E2E_DB;
const E2E_BASE_URL = process.env.PUBLIC_BASE_URL;
const READY = Boolean(STAFF_PASSWORD && E2E_DB && E2E_BASE_URL);

// Репетиция ходит в свою базу: `playwright.config.ts` грузит `.env.local`
// поверх окружения, поэтому адрес передаётся отдельной переменной.
let prisma: PrismaClient;

const STAFF = { username: "e2e_plwt_owner", password: STAFF_PASSWORD ?? "" };
const SLUG = "e2e-plwt-network";

/**
 * Идентификатор пункта задан, а не сгенерирован, и это важно: имитатор
 * зарядника работает только на пункте из `PLWT_SIM_POINT_ID`, а это окружение
 * процесса — оно известно до того, как тест заведёт свою фикстуру. С
 * постоянным id репетицию можно запустить так, чтобы пункт теста и был
 * пунктом-имитатором.
 */
const POINT_ID = "e2eplwtpoint0000000000000";

let pointId: string;
let operatorId: string;
let apiBase: string;

test.describe.configure({ mode: "serial" });
test.use({ baseURL: E2E_BASE_URL ?? "http://127.0.0.1:3002" });

async function wipe() {
  const where = { point: { operator: { slug: SLUG } } } as const;
  await prisma.plwtChargeSession.deleteMany({ where: { pointId: POINT_ID } });
  await prisma.plwtSessionTick.deleteMany({ where: { session: where } });
  await prisma.plwtChargeSession.deleteMany({ where });
  await prisma.acceptancePoint.deleteMany({ where: { operator: { slug: SLUG } } });
  await prisma.chargerOperator.deleteMany({ where: { slug: SLUG } });
  await prisma.user.deleteMany({ where: { username: STAFF.username } });
}

test.beforeAll(async () => {
  // Без всех трёх строк фикстуру не заводим вовсе: учётка с пустым паролем на
  // чужой базе — ровно то, чего пункт 2 велит не делать.
  if (!READY) return;
  prisma = new PrismaClient({ datasources: { db: { url: E2E_DB! } } });
  await wipe();
  apiBase = process.env.PLWT_API_BASE ?? "http://127.0.0.1:3002";

  const hash = await bcrypt.hash(STAFF.password, 10);
  const owner = await prisma.user.upsert({
    where: { username: STAFF.username },
    update: { passwordHash: hash },
    create: { username: STAFF.username, passwordHash: hash },
  });
  const operator = await prisma.chargerOperator.create({
    data: {
      slug: SLUG,
      displayName: "E2E PLWT network",
      claimedById: owner.id,
      claimedAt: new Date(),
    },
  });
  operatorId = operator.id;
  const point = await prisma.acceptancePoint.create({
    data: {
      id: POINT_ID,
      operatorId: operator.id,
      type: "CHARGING_STATION",
      name: "E2E PLWT depot",
      status: "PUBLISHED",
      country: "SK",
      city: "Bratislava",
      addressLine: "Hlavná 1",
      open24: true,
      publishedAt: new Date(),
      connectors: {
        create: [{ type: "TYPE2", powerKw: new Prisma.Decimal(22), quantity: 1 }],
      },
    },
  });
  pointId = point.id;
});

test.afterAll(async () => {
  if (!READY) return;
  await wipe();
  await prisma.$disconnect();
});

test("терминал PLWT: закрытый гейт говорит правду, открытый проходит весь путь", async ({
  page,
}) => {
  test.skip(
    !STAFF_PASSWORD || !READY,
    "нет E2E_PLWT_PASSWORD, PLWT_E2E_DB или PUBLIC_BASE_URL — прогон только на отдельной сборке с отдельной базой",
  );

  await signInWithPassword(page, STAFF);
  await page.goto(`/en/me/charger-operator/${operatorId}/points/${pointId}`);

  const terminal = page.getByTestId("plwt-terminal");
  const closed = page.getByTestId("plwt-closed");

  // Какая ветка — решает сборка, а не наше предположение о ней.
  if (await closed.isVisible().catch(() => false)) {
    await expect(closed).toContainText(/PLWT/);
    await expect(page.getByTestId("plwt-create")).toHaveCount(0);
    return;
  }

  await expect(terminal).toBeVisible();
  await page.getByTestId("plwt-kwh").fill("4");
  await page.getByTestId("plwt-create").click();

  // 1 и 2 раздела 9: сессия создана, QR и код на экране, отсчёт идёт.
  const code = page.getByTestId("plwt-code");
  await expect(code).toBeVisible();
  await expect(page.getByTestId("plwt-qr")).toBeVisible();
  await expect(page.getByTestId("plwt-countdown")).toContainText(/\d:\d\d/);
  const sessionCode = (await code.textContent())?.trim() ?? "";
  expect(sessionCode).toMatch(/^[A-Za-z0-9]{16}$/);

  const session = await prisma.plwtChargeSession.findUniqueOrThrow({
    where: { code: sessionCode },
  });
  expect(session.status).toBe("AWAITING_HOLD");

  // Раздел 6.5: имитация говорит о себе крупно, и не иначе как по окружению.
  if (session.simulated) {
    await expect(page.getByTestId("plwt-simulated")).toBeVisible();
  }

  const token = process.env.PLWT_ORACLE_TOKEN;
  test.skip(!token, "служебный токен оракула знает только оракул — путь API пропущен");

  // 3 раздела 9: путь оракула служебными вызовами с локальным токеном.
  const api = await playwrightRequest.newContext({
    baseURL: apiBase,
    extraHTTPHeaders: { authorization: `Bearer ${token}` },
  });
  const post = async (path: string, body: unknown) =>
    api.post(`/api/internal/plwt/sessions/${session.id}/${path}`, {
      headers: { "idempotency-key": `e2e-${path}-${session.id}`, "content-type": "application/json" },
      data: body,
    });

  const held = await post("hold", {
    holdId: `e2e-${session.id}`,
    payer: "tr5RehearsalPayerAddress",
    amountUnits: 4_000,
    expiresAt: Date.now() + 3_600_000,
    block: 7_112_884,
    txIndex: 3,
    eventIndex: 1,
  });
  expect(held.status(), await held.text()).toBe(200);
  expect(await held.json()).toMatchObject({ accepted: true, plannedKwh: "4.000" });

  // Имитатор — только на пункте из `PLWT_SIM_POINT_ID`; на любом другом это
  // честные 403, и тогда проверять дальше нечего.
  const metered = await post("sim-meter", { kwhTotal: 2.5, powerKw: 22 });
  test.skip(
    metered.status() === 403 && !session.simulated,
    "пункт теста не назначен имитатором — путь показаний пропущен",
  );
  expect(metered.status(), await metered.text()).toBe(200);

  const captured = await post("captured", { capturedUnits: 2_500, block: 7_112_890, tx: "5-0" });
  expect(captured.status(), await captured.text()).toBe(200);

  const stopped = await post("stop", { reason: "oracle:hold-expiring" });
  expect(stopped.status(), await stopped.text()).toBe(200);

  const settled = await post("settled", {
    capturedUnits: 2_500,
    refundedUnits: 1_500,
    closeBlock: 7_112_999,
    closeTx: "11-0",
    closeReason: "Closed",
  });
  expect(settled.status(), await settled.text()).toBe(200);
  expect(await settled.json()).toMatchObject({
    receipt: { deliveredKwh: "2.500", capturedPlwt: "2.500", refundedPlwt: "1.500" },
  });
  await api.dispose();

  // 3 раздела 9, конец: чек выдан и открывается по коду, без входа.
  await page.goto(`/en/plwt/${sessionCode}`);
  await expect(page.getByTestId("plwt-receipt")).toBeVisible();
  await expect(page.locator("body")).toContainText("2.500 kWh");
  await expect(page.locator("body")).toContainText("2.500 PLWT");
  await expect(page.locator("body")).toContainText("1.500 PLWT");
  await expect(page.locator("body")).toContainText("7112999");
});
