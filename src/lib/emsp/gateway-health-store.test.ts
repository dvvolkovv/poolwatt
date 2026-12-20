// Здоровье шлюза по журналу обмена — с базой. На боевом боксе не прогоняется:
// `poolwatt_test` там в одном Postgres с боевой базой (CLAUDE.md, ревью 7b).

import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";

import { readGatewayHealth } from "./gateway-health";
import { PRIMARY_HUB_ID } from "./hubs";

const HUB = PRIMARY_HUB_ID;
const PREFIX = "test_gwhealth_";
const MINUTE = 60_000;
const HOUR = 3_600_000;
const NOW = new Date();

const CLOSED = { HUB_ROAMING: "closed" } as Record<string, string | undefined>;

async function cleanup() {
  await prisma.hubMessage.deleteMany({ where: { correlationId: { startsWith: PREFIX } } });
  await prisma.roamingSession.deleteMany({
    where: { hubId: HUB, sessionId: { startsWith: PREFIX } },
  });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

async function message(args: {
  module: string;
  direction: "IN" | "OUT";
  action?: string;
  ok?: boolean;
  error?: string | null;
  ageMs?: number;
  correlationId?: string;
}) {
  const ageMs = args.ageMs ?? MINUTE;
  await prisma.hubMessage.create({
    data: {
      hubId: HUB,
      direction: args.direction,
      module: args.module,
      action: args.action ?? "pullEvseData",
      correlationId: args.correlationId ?? `${PREFIX}${args.module}-${args.direction}-${ageMs}`,
      ok: args.ok ?? true,
      error: args.error ?? null,
      payload: {},
      receivedAt: new Date(NOW.getTime() - ageMs),
      retainUntil: new Date(NOW.getTime() + 10 * 365 * 24 * HOUR),
    },
  });
}

beforeEach(cleanup);
afterAll(async () => {
  await cleanup();
  await prisma.$disconnect();
});

describe("чтение здоровья шлюза", () => {
  it("пустой журнал — тишина, а не зелёный", async () => {
    const health = await readGatewayHealth(HUB, NOW, prisma, CLOSED);
    expect(health.failures.state).toBe("idle");
    expect(health.gateOpen).toBe(false);
    expect(health.freshness).toHaveLength(4);
    expect(health.stale.never).toHaveLength(4);
  });

  it("считает долю неудач за час по ответам хаба", async () => {
    await message({ module: "Locations", direction: "OUT" });
    await message({ module: "Locations", direction: "IN", ok: true });
    await message({ module: "Sessions", direction: "IN", ok: false, error: "хаб ответил 502" });
    // Старше часа — в счёт не идёт.
    await message({ module: "Sessions", direction: "IN", ok: false, ageMs: 3 * HOUR });

    const health = await readGatewayHealth(HUB, NOW, prisma, CLOSED);
    expect(health.failures.total).toBe(2);
    expect(health.failures.failed).toBe(1);
    expect(health.failures.modules.map((m) => m.module)).toEqual(["Sessions", "Locations"]);
  });

  it("возраст выгрузки берётся по удачному обмену, а не по любому", async () => {
    await message({
      module: "Locations",
      direction: "OUT",
      action: "pullEvseData",
      ok: false,
      ageMs: 10 * MINUTE,
    });
    const health = await readGatewayHealth(HUB, NOW, prisma, CLOSED);
    expect(health.freshness.find((f) => f.action === "pullEvseData")?.state).toBe("never");
  });

  it("команда без строки ответа попадает в «без ответа», с отказом — в «отказ»", async () => {
    await message({
      module: "Commands",
      direction: "OUT",
      action: "AuthorizeRemoteStart",
      correlationId: `${PREFIX}s-1`,
    });
    await message({
      module: "Commands",
      direction: "OUT",
      action: "AuthorizeRemoteStart",
      correlationId: `${PREFIX}s-2`,
    });
    await message({
      module: "Commands",
      direction: "IN",
      action: "AuthorizeRemoteStart",
      correlationId: `${PREFIX}s-2`,
      ok: false,
      error: "хаб недоступен",
    });

    const health = await readGatewayHealth(HUB, NOW, prisma, CLOSED);
    expect(health.commands.unanswered.map((r) => r.correlationId)).toEqual([`${PREFIX}s-1`]);
    expect(health.commands.refused.map((r) => r.correlationId)).toEqual([`${PREFIX}s-2`]);
  });

  it("команда старше суток в разбор не идёт: исход давно разобран или неважен", async () => {
    await message({
      module: "Commands",
      direction: "OUT",
      action: "AuthorizeRemoteStart",
      correlationId: `${PREFIX}s-old`,
      ageMs: 30 * HOUR,
    });
    const health = await readGatewayHealth(HUB, NOW, prisma, CLOSED);
    expect(health.commands.unanswered).toEqual([]);
  });

  it("сеанс без итоговой записи считается по порогам ТЗ — 24 и 48 часов", async () => {
    const user = await prisma.user.create({
      data: { username: `${PREFIX}driver`, passwordHash: null },
    });
    await prisma.roamingSession.create({
      data: {
        hubId: HUB,
        sessionId: `${PREFIX}stuck`,
        evseId: "DE*ABC*E1",
        userId: user.id,
        status: "COMPLETED",
        endedAt: new Date(NOW.getTime() - 50 * HOUR),
      },
    });

    const health = await readGatewayHealth(HUB, NOW, prisma, CLOSED);
    expect(health.stuck).toMatchObject({ overDay: 1, overTwoDays: 1 });
  });

  it("чужой хаб в счёт не идёт", async () => {
    await prisma.hubMessage.create({
      data: {
        hubId: "load-probe-gwhealth",
        direction: "IN",
        module: "Sessions",
        action: "pullEvseData",
        correlationId: `${PREFIX}alien`,
        ok: false,
        payload: {},
        receivedAt: new Date(NOW.getTime() - MINUTE),
        retainUntil: new Date(NOW.getTime() + 10 * 365 * 24 * HOUR),
      },
    });
    const health = await readGatewayHealth(HUB, NOW, prisma, CLOSED);
    expect(health.failures.state).toBe("idle");
  });
});
