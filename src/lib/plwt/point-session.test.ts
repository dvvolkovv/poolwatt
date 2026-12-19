// Терминал «Зарядка за PLWT» после перезагрузки страницы пункта — находка
// живой пробы 19.12 (задание канала 20261219T1130Z-fa5852): владелец ушёл со
// страницы и вернулся, блок показал форму новой сессии, и остановить идущую
// зарядку стало нечем.
//
// Проверяется то, чем владелец пользуется на деле: сама страница пункта и
// разметка терминала, которую она отдаёт.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { prisma } from "@/lib/prisma";
import { PlwtTerminal, type SessionState } from "@/components/plwt/plwt-terminal";
import { seedPlwtPoint, wipePlwtPoint, type PlwtPointFixture } from "./__fixtures__/plwt-point";
import { PlwtSessionStatus } from "@prisma/client";
import { acceptHold, createSession } from "./hold-service";
import { LIVE_STATUSES, type TerminalSession } from "./point-session";

const authSession = vi.fn();
vi.mock("@/lib/auth", () => ({ auth: () => authSession() }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

// События уходят через Redis; в этом прогоне шины нет и не надо.
vi.mock("@/lib/exchange/realtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/exchange/realtime")>()),
  publish: async () => undefined,
}));

// Переводы — настоящие, из messages/ru.json: проверяются строки, которые
// видит владелец.
vi.mock("next-intl/server", async () => {
  const { readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const messages = JSON.parse(readFileSync(join(process.cwd(), "messages/ru.json"), "utf8"));
  return {
    setRequestLocale: () => undefined,
    getTranslations: async (namespace: string) => {
      const table = namespace
        .split(".")
        .reduce((node: Record<string, unknown>, part) => node[part] as Record<string, unknown>, messages);
      const t = (key: string) => String(table[key]);
      t.raw = (key: string) => table[key];
      return t;
    },
  };
});
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  redirect: () => {
    throw new Error("NEXT_REDIRECT");
  },
  useRouter: () => ({ refresh: () => undefined, push: () => undefined }),
}));

// Тип сервера и тип терминала — одно и то же, в обе стороны.
const toTerminal = (s: TerminalSession): SessionState => s;
const toServer = (s: SessionState): TerminalSession => s;
void toTerminal;
void toServer;

const SESSION_STATE_KEYS = [
  "id",
  "code",
  "status",
  "simulated",
  "requestedKwh",
  "plannedKwh",
  "deliveredKwh",
  "payExpiresAt",
  "payer",
  "heldUnits",
  "capturedUnits",
  "refundedUnits",
].sort();

const PREFIX = "test_pointsess_";
const STATION = "tr5StationAddressForPointSession";
const PAYER = "tr5PayerOfThePointSessionTest";
const TOKEN_HASH = createHash("sha256").update("token").digest("hex");

let fx: PlwtPointFixture;
let actions: typeof import("@/app/[locale]/me/charger-operator/[id]/points/[pointId]/plwt-actions");
let page: typeof import("@/app/[locale]/me/charger-operator/[id]/points/[pointId]/page");

const saved: Record<string, string | undefined> = {};
function setEnv(values: Record<string, string | undefined>) {
  for (const [key, value] of Object.entries(values)) {
    if (!(key in saved)) saved[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

type TerminalProps = Parameters<typeof PlwtTerminal>[0];

/** Пропсы терминала в дереве, которое отдала страница. */
function findTerminal(node: unknown): TerminalProps | null {
  if (!node || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findTerminal(child);
      if (found) return found;
    }
    return null;
  }
  const el = node as { type?: unknown; props?: { children?: unknown } };
  if (el.type === PlwtTerminal) return el.props as unknown as TerminalProps;
  return findTerminal(el.props?.children);
}

/** Владелец сети открывает страницу пункта — как после ухода и возврата. */
async function reload(pointId = fx.pointId): Promise<{ props: TerminalProps; html: string }> {
  authSession.mockResolvedValue({ user: { id: fx.ownerUserId, username: "u", role: "USER" } });
  const tree = await page.default({
    params: Promise.resolve({ locale: "ru", id: fx.operatorId, pointId }),
  });
  const props = findTerminal(tree);
  if (!props) throw new Error("на странице нет терминала PLWT");
  return { props, html: renderToStaticMarkup(createElement(PlwtTerminal, props)) };
}

async function created(now?: Date) {
  return createSession({
    pointId: fx.pointId,
    connectorId: fx.connectorId,
    requestedKwh: 10,
    actorUserId: fx.ownerUserId,
    now,
  });
}

async function active(now?: Date) {
  const s = await created(now);
  const verdict = await acceptHold({
    sessionId: s.id,
    holdId: `hold-${s.id}`,
    payer: PAYER,
    amountUnits: BigInt(10_000),
    expiresAt: new Date(Date.now() + 3_600_000),
    block: BigInt(1),
    txIndex: 0,
    eventIndex: 0,
  });
  expect(verdict.accepted).toBe(true);
  return s;
}

const statusOf = async (id: string) =>
  (await prisma.plwtChargeSession.findUniqueOrThrow({ where: { id }, select: { status: true } }))
    .status;

beforeAll(async () => {
  setEnv({
    PLWT_HOLDS: "open",
    PLWT_STATION_ADDRESS: STATION,
    PLWT_ORACLE_TOKEN_SHA256: TOKEN_HASH,
    PLWT_MIN_KWH: "2",
    PLWT_SIM_POINT_ID: undefined,
  });
  await wipePlwtPoint(PREFIX);
  actions = await import("@/app/[locale]/me/charger-operator/[id]/points/[pointId]/plwt-actions");
  page = await import("@/app/[locale]/me/charger-operator/[id]/points/[pointId]/page");
});

beforeEach(async () => {
  await wipePlwtPoint(PREFIX);
  fx = await seedPlwtPoint(PREFIX);
  authSession.mockReset();
});

afterAll(async () => {
  await wipePlwtPoint(PREFIX);
  setEnv(saved);
});

describe("терминал PLWT после перезагрузки страницы пункта", () => {
  it("ACTIVE: живая сессия и «Остановить зарядку»; нажатие — requestStop, FINISHING", async () => {
    const s = await active();

    const { props, html } = await reload();
    expect(props.initialSession).toMatchObject({ id: s.id, status: "ACTIVE", payer: null });
    expect(JSON.stringify(props)).not.toContain(PAYER);
    expect(props.initialQr).toBeUndefined();
    expect(html).toContain("Идёт зарядка");
    expect(html).toContain('data-testid="plwt-stop"');
    expect(html).toContain("Остановить зарядку");
    expect(html).not.toContain('data-testid="plwt-create"');

    // Кнопка зовёт ровно это действие с id из подставленной сессии.
    const stopped = await actions.stopPlwtSessionAction({ sessionId: props.initialSession!.id });
    expect(stopped).toMatchObject({ ok: true, session: { status: "FINISHING" } });
    expect(await statusOf(s.id)).toBe("FINISHING");
    expect(
      await prisma.plwtChargeSession.findUniqueOrThrow({
        where: { id: s.id },
        select: { closeReason: true },
      }),
    ).toEqual({ closeReason: "button" });
  });

  it("AWAITING_HOLD в окне оплаты: тот же QR, тот же session_ref и код", async () => {
    authSession.mockResolvedValue({ user: { id: fx.ownerUserId, username: "u", role: "USER" } });
    const made = await actions.createPlwtSessionAction({
      pointId: fx.pointId,
      connectorId: fx.connectorId,
      requestedKwh: 10,
    });
    expect(made.ok).toBe(true);
    const createdSession = made.session as { id: string; code: string; sessionRef: string };

    const { props, html } = await reload();
    expect(props.initialSession?.id).toBe(createdSession.id);
    expect(props.initialSession?.code).toBe(createdSession.code);
    expect(props.initialQr).toBe(made.qr);
    expect(props.initialQr).toContain(`&session=${createdSession.code}&`);
    // session_ref кошелёк выводит из кода; в базе он тот же, что при создании.
    const row = await prisma.plwtChargeSession.findUniqueOrThrow({
      where: { id: createdSession.id },
      select: { sessionRef: true },
    });
    expect(row.sessionRef).toBe(createdSession.sessionRef);
    expect(await prisma.plwtChargeSession.count({ where: { pointId: fx.pointId } })).toBe(1);

    expect(html).toContain("Ждём оплату");
    expect(html).toContain(createdSession.code);
    expect(html).not.toContain('data-testid="plwt-create"');
  });

  it("AWAITING_HOLD после payExpiresAt: ни QR, ни сессии — форма новой", async () => {
    const s = await created();
    await prisma.plwtChargeSession.update({
      where: { id: s.id },
      data: { payExpiresAt: new Date(Date.now() - 1_000) },
    });

    const { props, html } = await reload();
    expect(props.initialSession).toBeUndefined();
    expect(props.initialQr).toBeUndefined();
    expect(html).toContain('data-testid="plwt-create"');
    expect(html).not.toContain(s.code);
    expect(html).not.toContain('data-testid="plwt-code"');
  });

  it("FINISHING: сессия видна, кнопки «Остановить» нет — как у терминала сейчас", async () => {
    const s = await active();
    authSession.mockResolvedValue({ user: { id: fx.ownerUserId, username: "u", role: "USER" } });
    await actions.stopPlwtSessionAction({ sessionId: s.id });
    expect(await statusOf(s.id)).toBe("FINISHING");

    const { props, html } = await reload();
    expect(props.initialSession).toMatchObject({ id: s.id, status: "FINISHING" });
    expect(html).toContain("Завершается");
    expect(html).not.toContain('data-testid="plwt-stop"');
    expect(html).not.toContain('data-testid="plwt-create"');
  });

  it.each(["SETTLED", "EXPIRED_UNPAID"] as const)("%s: форма новой сессии", async (status) => {
    const s = await created();
    await prisma.plwtChargeSession.update({ where: { id: s.id }, data: { status } });

    const { props, html } = await reload();
    expect(props.initialSession).toBeUndefined();
    expect(props.initialQr).toBeUndefined();
    expect(html).toContain('data-testid="plwt-create"');
    expect(html).not.toContain(s.code);
  });

  it("живая сессия другого пункта не показывается", async () => {
    const other = await createSession({
      pointId: fx.otherPointId,
      connectorId: fx.otherConnectorId,
      requestedKwh: 10,
      actorUserId: fx.strangerUserId,
    });

    const { props, html } = await reload();
    expect(props.initialSession).toBeUndefined();
    expect(props.initialQr).toBeUndefined();
    expect(html).not.toContain(other.code);
    expect(html).toContain('data-testid="plwt-create"');

    // И саму чужую страницу владелец не открывает: доступ не шире прежнего.
    await expect(reload(fx.otherPointId)).rejects.toThrow("NEXT_NOT_FOUND");
  });

  it("гейт закрыт: «Оплата PLWT ещё не подключена.», initialSession нет", async () => {
    const s = await active();
    setEnv({ PLWT_HOLDS: undefined });
    try {
      const { props, html } = await reload();
      expect(props.open).toBe(false);
      expect(props.initialSession).toBeUndefined();
      expect(props.initialQr).toBeUndefined();
      expect(html).toContain("Оплата PLWT ещё не подключена.");
      expect(html).not.toContain(s.code);
      expect(html).not.toContain('data-testid="plwt-stop"');
    } finally {
      setEnv({ PLWT_HOLDS: "open" });
    }
  });

  it("две живые сессии одного пункта: показывается самая свежая", async () => {
    const older = await active(new Date(Date.now() - 60_000));
    const newer = await active(new Date(Date.now() - 1_000));

    const { props, html } = await reload();
    expect(props.initialSession?.id).toBe(newer.id);
    expect(html).not.toContain(older.code);
  });

  it("просроченное ожидание оплаты не заслоняет идущую зарядку того же пункта", async () => {
    const charging = await active(new Date(Date.now() - 120_000));
    const stale = await created(new Date(Date.now() - 60_000));
    await prisma.plwtChargeSession.update({
      where: { id: stale.id },
      data: { payExpiresAt: new Date(Date.now() - 1_000) },
    });

    const { props, html } = await reload();
    expect(props.initialSession).toMatchObject({ id: charging.id, status: "ACTIVE" });
    expect(html).toContain('data-testid="plwt-stop"');
  });

  it("закрытые статусы (SETTLED, EXPIRED_UNPAID и прочие не живые): форма новой сессии", async () => {
    const closed = Object.values(PlwtSessionStatus).filter(
      (st) => !(LIVE_STATUSES as readonly string[]).includes(st),
    );
    expect(closed).toEqual(expect.arrayContaining(["SETTLED", "EXPIRED_UNPAID"]));
    for (const st of closed) {
      await wipePlwtPoint(PREFIX);
      fx = await seedPlwtPoint(PREFIX);
      const s = await created();
      await prisma.plwtChargeSession.update({ where: { id: s.id }, data: { status: st } });
      const { props, html } = await reload();
      expect(props.initialSession, st).toBeUndefined();
      expect(props.initialQr, st).toBeUndefined();
      expect(html, st).toContain('data-testid="plwt-create"');
      expect(html, st).not.toContain(s.code);
    }
  });

  it("ключи initialSession — ровно поля SessionState из ответа create, ничего сверх", async () => {
    authSession.mockResolvedValue({ user: { id: fx.ownerUserId, username: "u", role: "USER" } });
    const made = await actions.createPlwtSessionAction({
      pointId: fx.pointId,
      connectorId: fx.connectorId,
      requestedKwh: 10,
    });
    const createdSession = made.session as Record<string, unknown>;
    const other = await createSession({
      pointId: fx.otherPointId,
      connectorId: fx.otherConnectorId,
      requestedKwh: 10,
      actorUserId: fx.strangerUserId,
    });

    const { props } = await reload();
    const initial = props.initialSession as unknown as Record<string, unknown>;
    expect(Object.keys(initial).sort()).toEqual(SESSION_STATE_KEYS);
    // Каждое поле — то же, что в ответе create.
    for (const key of SESSION_STATE_KEYS) expect(initial[key]).toEqual(createdSession[key]);
    // Ни реквизитов оракула и удержания, ни чужого кода.
    for (const key of ["sessionRef", "holdId", "pointId", "operatorId", "openTx", "closeTx"]) {
      expect(initial).not.toHaveProperty(key);
    }
    expect(JSON.stringify(props)).not.toContain(other.code);
    expect(JSON.stringify(props)).not.toContain(other.id);
    expect(initial.payer).toBeNull();
  });
});
