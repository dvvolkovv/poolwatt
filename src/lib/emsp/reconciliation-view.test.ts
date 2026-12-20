// Чтение сверки для страницы — с базой. На боевом боксе не прогоняется:
// `poolwatt_test` там в одном Postgres с боевой базой (CLAUDE.md, ревью 7b).

import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";

import { PRIMARY_HUB_ID } from "./hubs";
import {
  readReconciliationPeriod,
  readReconciliationPeriods,
} from "./reconciliation-view";

const HUB = PRIMARY_HUB_ID;
const PREFIX = "test_recview_";
const DAY = 24 * 60 * 60 * 1000;
const START = new Date("2026-12-18T00:00:00.000Z");

async function cleanup() {
  await prisma.roamingReconciliation.deleteMany({
    where: { hubId: HUB, note: { startsWith: PREFIX } },
  });
  await prisma.roamingHold.deleteMany({
    where: { idempotencyKey: { startsWith: PREFIX } },
  });
  await prisma.roamingCdr.deleteMany({ where: { hubId: HUB, cdrId: { startsWith: PREFIX } } });
  await prisma.roamingSession.deleteMany({
    where: { hubId: HUB, sessionId: { startsWith: PREFIX } },
  });
  await prisma.roamingParty.deleteMany({ where: { hubId: HUB, partyId: { startsWith: PREFIX } } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

async function period(args: {
  kind?: "DAILY_CDR" | "MONTHLY_INVOICE";
  periodStart?: Date;
  diffCount?: number;
}) {
  const periodStart = args.periodStart ?? START;
  return prisma.roamingReconciliation.create({
    data: {
      hubId: HUB,
      kind: args.kind ?? "DAILY_CDR",
      periodStart,
      periodEnd: new Date(periodStart.getTime() + DAY),
      status: (args.diffCount ?? 0) > 0 ? "MISMATCHED" : "MATCHED",
      ourCount: 1,
      ourTotal: "17.20",
      theirCount: 1,
      theirTotal: "15.80",
      diffCount: args.diffCount ?? 0,
      diffTotal: "1.40",
      marginTotal: "5.60",
      note: `${PREFIX}период`,
    },
  });
}

/** Сеанс с итоговой записью и списанным холдом — то, что разбирают. */
async function chargedSession(cdrId: string) {
  const user = await prisma.user.create({
    data: { username: `${PREFIX}driver`, passwordHash: null },
  });
  const party = await prisma.roamingParty.create({
    data: { hubId: HUB, partyId: `${PREFIX}zse`, countryCode: "SK", role: "CPO", name: "ZSE Drive" },
  });
  const session = await prisma.roamingSession.create({
    data: {
      hubId: HUB,
      sessionId: `${PREFIX}sess`,
      evseId: "SK*PWT*E1",
      userId: user.id,
      partyRowId: party.id,
      status: "COMPLETED",
      endedAt: new Date(START.getTime() + 3600_000),
    },
  });
  await prisma.roamingCdr.create({
    data: {
      hubId: HUB,
      cdrId,
      sessionRowId: session.id,
      evseId: "SK*PWT*E1",
      currency: "EUR",
      totalEnergyKwh: "24.000",
      totalTimeSec: 3600,
      cpoTotal: "17.20",
      periods: [],
      startedAt: START,
      endedAt: new Date(START.getTime() + 3600_000),
    },
  });
  await prisma.roamingHold.create({
    data: {
      sessionRowId: session.id,
      userId: user.id,
      idempotencyKey: `${PREFIX}hold`,
      status: "CAPTURED",
      amount: "25.00",
      cdrId,
      capturedAmount: "22.80",
      capturedAt: new Date(START.getTime() + 3700_000),
    },
  });
  return { session, user };
}

beforeEach(cleanup);
afterAll(async () => {
  await cleanup();
  await prisma.$disconnect();
});

describe("перечень периодов", () => {
  it("пустая база — пустой перечень, а не отказ", async () => {
    const rows = await readReconciliationPeriods(HUB);
    expect(rows.filter((r) => r.note?.startsWith(PREFIX))).toEqual([]);
  });

  it("свежий период первым", async () => {
    await period({ periodStart: START });
    await period({ periodStart: new Date(START.getTime() + DAY) });

    const rows = (await readReconciliationPeriods(HUB)).filter((r) =>
      r.note?.startsWith(PREFIX),
    );
    expect(rows.map((r) => r.periodStart.toISOString())).toEqual([
      new Date(START.getTime() + DAY).toISOString(),
      START.toISOString(),
    ]);
  });

  it("числа приходят числами, а не строками Decimal", async () => {
    await period({ diffCount: 1 });
    const row = (await readReconciliationPeriods(HUB)).find((r) => r.note?.startsWith(PREFIX));
    expect(row?.ourTotal).toBe(17.2);
    expect(row?.diffTotal).toBe(1.4);
    expect(row?.marginTotal).toBe(5.6);
  });
});

describe("разбор периода по сеансам", () => {
  it("несуществующий период — null, а не пустая страница", async () => {
    expect(await readReconciliationPeriod("нет-такого")).toBeNull();
  });

  it("строка с разной суммой несёт сеанс, водителя, точку и списанное", async () => {
    const cdrId = `${PREFIX}CDR-1`;
    await chargedSession(cdrId);
    const row = await period({ diffCount: 1 });
    await prisma.roamingReconciliationItem.create({
      data: {
        reconciliationRowId: row.id,
        cdrId,
        kind: "AMOUNT_DIFF",
        ourTotal: "17.20",
        theirTotal: "15.80",
      },
    });

    const detail = await readReconciliationPeriod(row.id);
    expect(detail?.items).toHaveLength(1);
    expect(detail?.items[0]).toMatchObject({
      cdrId,
      kind: "AMOUNT_DIFF",
      ourTotal: 17.2,
      theirTotal: 15.8,
      sessionId: `${PREFIX}sess`,
      sessionStatus: "COMPLETED",
      driver: `${PREFIX}driver`,
      evseId: "SK*PWT*E1",
      operatorName: "ZSE Drive",
      capturedAmount: 22.8,
    });
    expect(detail?.items[0].diff).toBeCloseTo(1.4, 2);
  });

  it("«записи у нас нет» остаётся строкой — без сеанса и без нашего итога", async () => {
    // Самое дорогое расхождение из трёх: оператор выставил счёт за зарядку,
    // которой мы не знаем. Пропустить её значит заплатить за неё.
    const row = await period({ diffCount: 1 });
    await prisma.roamingReconciliationItem.create({
      data: {
        reconciliationRowId: row.id,
        cdrId: `${PREFIX}CDR-НЕТ`,
        kind: "MISSING_OURS",
        theirTotal: "9.50",
      },
    });

    const detail = await readReconciliationPeriod(row.id);
    expect(detail?.items[0]).toMatchObject({
      kind: "MISSING_OURS",
      ourTotal: null,
      theirTotal: 9.5,
      sessionId: null,
      driver: null,
    });
    expect(detail?.items[0].diff).toBeCloseTo(9.5, 2);
  });

  it("период без расхождений отдаёт свои итоги и пустой разбор", async () => {
    const row = await period({ diffCount: 0 });
    const detail = await readReconciliationPeriod(row.id);
    expect(detail?.items).toEqual([]);
    expect(detail?.period.status).toBe("MATCHED");
    expect(detail?.period.marginTotal).toBe(5.6);
  });
});
