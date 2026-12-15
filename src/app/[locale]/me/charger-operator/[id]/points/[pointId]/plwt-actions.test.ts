// Право на терминал — раздел 6 поручения 2026-12-15: «создавать и
// останавливать сессии может только вошедший персонал этого пункта».

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import {
  seedPlwtPoint,
  wipePlwtPoint,
  type PlwtPointFixture,
} from "@/lib/plwt/__fixtures__/plwt-point";

const session = vi.fn();
vi.mock("@/lib/auth", () => ({ auth: () => session() }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));

const PREFIX = "test_terminal_";
const TOKEN_HASH = createHash("sha256").update("token").digest("hex");

let fx: PlwtPointFixture;
let actions: typeof import("./plwt-actions");

const saved: Record<string, string | undefined> = {};

function setEnv(values: Record<string, string | undefined>) {
  for (const [key, value] of Object.entries(values)) {
    if (!(key in saved)) saved[key] = process.env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

const signedIn = (userId: string) =>
  session.mockResolvedValue({ user: { id: userId, username: "u", role: "USER" } });

beforeAll(async () => {
  setEnv({
    PLWT_HOLDS: "open",
    PLWT_STATION_ADDRESS: "tr5StationAddressForTests",
    PLWT_ORACLE_TOKEN_SHA256: TOKEN_HASH,
    PLWT_MIN_KWH: "2",
  });
  await wipePlwtPoint(PREFIX);
  actions = await import("./plwt-actions");
});

beforeEach(async () => {
  await wipePlwtPoint(PREFIX);
  fx = await seedPlwtPoint(PREFIX);
  session.mockReset();
});

afterAll(async () => {
  await wipePlwtPoint(PREFIX);
  setEnv(saved);
});

/**
 * Сеансы **этого** пункта, а не все подряд.
 *
 * Было `count()` без условия, и тест мигал: соседние файлы идут в ту же базу
 * параллельно и в этот момент создают свои сеансы. Та же ловушка, на которой
 * когда-то мигал `snapshot.test.ts`.
 */
const sessionsHere = () => prisma.plwtChargeSession.count({ where: { pointId: fx.pointId } });

const create = (over: Record<string, unknown> = {}) =>
  actions.createPlwtSessionAction({
    pointId: fx.pointId,
    connectorId: fx.connectorId,
    requestedKwh: 10,
    ...over,
  });

describe("createPlwtSessionAction", () => {
  it("без входа — отказ", async () => {
    session.mockResolvedValue(null);
    expect(await create()).toMatchObject({ ok: false, code: "forbidden" });
    expect(await sessionsHere()).toBe(0);
  });

  it("чужой пункт — отказ", async () => {
    signedIn(fx.strangerUserId);
    expect(await create()).toMatchObject({ ok: false, code: "forbidden" });
    expect(await sessionsHere()).toBe(0);
  });

  it("персонал своего пункта — создаёт, и сразу с QR", async () => {
    signedIn(fx.ownerUserId);
    const result = await create();
    expect(result.ok).toBe(true);
    expect(result.session).toMatchObject({ status: "AWAITING_HOLD", requestedKwh: "10.000" });
    expect(result.qr).toBe(
      `trientes:plwt?instance=1&station=tr5StationAddressForTests&session=${
        (result.session as { code: string }).code
      }&kwh=10`,
    );
  });

  it("кВт·ч вне пределов — отказ по существу, а не по праву", async () => {
    signedIn(fx.ownerUserId);
    expect(await create({ requestedKwh: 1 })).toMatchObject({ ok: false, code: "invalid" });
    expect(await create({ requestedKwh: 51 })).toMatchObject({ ok: false, code: "invalid" });
  });

  it("закрытый гейт — отказ и ни одной сессии", async () => {
    signedIn(fx.ownerUserId);
    setEnv({ PLWT_HOLDS: undefined });
    try {
      expect(await create()).toMatchObject({ ok: false, code: "closed" });
      expect(await sessionsHere()).toBe(0);
    } finally {
      setEnv({ PLWT_HOLDS: "open" });
    }
  });
});

describe("stopPlwtSessionAction", () => {
  async function live() {
    signedIn(fx.ownerUserId);
    const created = await create();
    const id = (created.session as { id: string }).id;
    const { acceptHold } = await import("@/lib/plwt/hold-service");
    await acceptHold({
      sessionId: id,
      holdId: "hold-A",
      payer: "tr5Payer",
      amountUnits: BigInt(10_000),
      expiresAt: new Date(Date.now() + 3_600_000),
      block: BigInt(1),
      txIndex: 0,
      eventIndex: 0,
    });
    return id;
  }

  it("персонал своего пункта останавливает", async () => {
    const id = await live();
    const result = await actions.stopPlwtSessionAction({ sessionId: id });
    expect(result.ok).toBe(true);
    expect(result.session).toMatchObject({ status: "FINISHING", closeReason: "button" });
  });

  it("чужой пункт — отказ, и сеанс продолжается", async () => {
    const id = await live();
    signedIn(fx.strangerUserId);
    expect(await actions.stopPlwtSessionAction({ sessionId: id })).toMatchObject({
      ok: false,
      code: "forbidden",
    });
    const row = await prisma.plwtChargeSession.findUniqueOrThrow({ where: { id } });
    expect(row.status).toBe("ACTIVE");
  });

  it("без входа — отказ", async () => {
    const id = await live();
    session.mockResolvedValue(null);
    expect(await actions.stopPlwtSessionAction({ sessionId: id })).toMatchObject({
      ok: false,
      code: "forbidden",
    });
  });

  it("несуществующий сеанс не рассказывает о себе ничего", async () => {
    signedIn(fx.ownerUserId);
    expect(await actions.stopPlwtSessionAction({ sessionId: "nope" })).toMatchObject({
      ok: false,
      code: "forbidden",
    });
  });
});

describe("plwtTerminalLimits", () => {
  it("пределы берутся из окружения", async () => {
    setEnv({ PLWT_MIN_KWH: "3" });
    try {
      expect(await actions.plwtTerminalLimits()).toEqual({ open: true, minKwh: 3, maxKwh: 50 });
    } finally {
      setEnv({ PLWT_MIN_KWH: "2" });
    }
  });

  it("при закрытом гейте честно говорит «закрыто»", async () => {
    setEnv({ PLWT_HOLDS: undefined });
    try {
      expect((await actions.plwtTerminalLimits()).open).toBe(false);
    } finally {
      setEnv({ PLWT_HOLDS: "open" });
    }
  });
});
