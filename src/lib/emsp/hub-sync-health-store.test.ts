// Возраст выгрузок по журналу обмена — с базой. На боевом боксе не
// прогоняется: `poolwatt_test` там в одном Postgres с боевой базой.

import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";

import { PRIMARY_HUB_ID } from "./hubs";
import { readStuckSessions, readSyncFreshness } from "./hub-sync-health";

const HUB = PRIMARY_HUB_ID;
const PREFIX = "test_synchealth_";
const HOUR = 3_600_000;
const NOW = new Date();

async function cleanup() {
  await prisma.hubMessage.deleteMany({ where: { correlationId: { startsWith: PREFIX } } });
  await prisma.roamingSession.deleteMany({
    where: { hubId: HUB, sessionId: { startsWith: PREFIX } },
  });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

async function message(args: { action: string; ok: boolean; ageMs: number }) {
  await prisma.hubMessage.create({
    data: {
      hubId: HUB,
      direction: "OUT",
      module: "Locations",
      action: args.action,
      correlationId: `${PREFIX}${args.action}-${args.ageMs}`,
      ok: args.ok,
      payload: {},
      receivedAt: new Date(NOW.getTime() - args.ageMs),
      retainUntil: new Date(NOW.getTime() + 10 * 365 * 24 * HOUR),
    },
  });
}

beforeEach(cleanup);
afterAll(cleanup);

describe("возраст выгрузок по журналу", () => {
  it("берётся последняя удачная строка", async () => {
    await message({ action: "pullEvseData", ok: true, ageMs: 2 * HOUR });
    await message({ action: "pullEvseData", ok: true, ageMs: 30 * HOUR });

    const rows = await readSyncFreshness(HUB, NOW);
    const data = rows.find((row) => row.action === "pullEvseData");

    expect(data?.state).toBe("fresh");
    expect(Math.round((data?.ageMs ?? 0) / HOUR)).toBe(2);
  });

  it("отказ возраст не обновляет: выгрузка, которая не прошла, каталог не освежила", async () => {
    await message({ action: "pullEvseData", ok: true, ageMs: 30 * HOUR });
    await message({ action: "pullEvseData", ok: false, ageMs: 1 * HOUR });

    const rows = await readSyncFreshness(HUB, NOW);
    expect(rows.find((row) => row.action === "pullEvseData")?.state).toBe("stale");
  });

  it("чужой хаб в счёт не идёт", async () => {
    await prisma.hubMessage.create({
      data: {
        hubId: "gireve",
        direction: "OUT",
        module: "Locations",
        action: "pullEvseData",
        correlationId: `${PREFIX}other-hub`,
        ok: true,
        payload: {},
        receivedAt: NOW,
        retainUntil: new Date(NOW.getTime() + HOUR),
      },
    });

    const rows = await readSyncFreshness(HUB, NOW);
    expect(rows.find((row) => row.action === "pullEvseData")?.state).toBe("never");
  });

  it("входящее сообщение выгрузкой не считается", async () => {
    await prisma.hubMessage.create({
      data: {
        hubId: HUB,
        direction: "IN",
        module: "Locations",
        action: "pullEvseData",
        correlationId: `${PREFIX}inbound`,
        ok: true,
        payload: {},
        receivedAt: NOW,
        retainUntil: new Date(NOW.getTime() + HOUR),
      },
    });

    const rows = await readSyncFreshness(HUB, NOW);
    expect(rows.find((row) => row.action === "pullEvseData")?.state).toBe("never");
  });
});

describe("сеансы без итоговой записи", () => {
  it("считаются по обоим порогам ТЗ", async () => {
    const userId = (await prisma.user.create({ data: { username: `${PREFIX}driver` } })).id;
    for (const [name, ageMs] of [
      ["fresh", 2 * HOUR],
      ["day", 25 * HOUR],
      ["two-days", 49 * HOUR],
    ] as const) {
      await prisma.roamingSession.create({
        data: {
          hubId: HUB,
          sessionId: `${PREFIX}${name}`,
          userId,
          evseId: "SK*ABC*E1001",
          status: "COMPLETED",
          endedAt: new Date(NOW.getTime() - ageMs),
        },
      });
    }

    expect(await readStuckSessions(HUB, NOW)).toEqual({ overDay: 2, overTwoDays: 1 });
  });
});
