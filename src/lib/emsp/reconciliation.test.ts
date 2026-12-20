import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { FeatureClosedError } from "@/lib/exchange/gates";
import { prisma } from "@/lib/prisma";

import { reconcile } from "./reconciliation";

const HUB = "reconcile-test";
const PREFIX = "reconcile-";
const EVSE_ID = "SK*ABC*E3001";

const OPEN_ENV = {
  HUB_ROAMING: "open",
  EMSP_PROVIDER_ID: "SK-PWT",
  HUB_OICP_URL: "https://service.hubject.com",
  HUB_OICP_TOKEN: "secret-token",
};

const START = new Date("2026-12-19T00:00:00.000Z");
const END = new Date("2026-12-20T00:00:00.000Z");

let userId = "";

async function cleanup() {
  await prisma.roamingReconciliationItem.deleteMany({
    where: { reconciliation: { hubId: HUB } },
  });
  await prisma.roamingReconciliation.deleteMany({ where: { hubId: HUB } });
  await prisma.roamingHold.deleteMany({ where: { session: { hubId: HUB } } });
  await prisma.roamingCdr.deleteMany({ where: { hubId: HUB } });
  await prisma.roamingSession.deleteMany({ where: { hubId: HUB } });
  await prisma.auditLog.deleteMany({ where: { entity: "RoamingReconciliation" } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

/** Итоговая запись у нас, с окончанием внутри периода. */
async function ourCdr(cdrId: string, cpoTotal: number, endedAt = new Date("2026-12-19T10:30:00.000Z")) {
  return prisma.roamingCdr.create({
    data: {
      hubId: HUB,
      cdrId,
      evseId: EVSE_ID,
      currency: "EUR",
      totalEnergyKwh: 30,
      totalTimeSec: 1800,
      cpoTotal,
      periods: [],
      startedAt: new Date(endedAt.getTime() - 1_800_000),
      endedAt,
    },
  });
}

beforeEach(async () => {
  await cleanup();
  const user = await prisma.user.create({
    data: { username: `${PREFIX}driver`, passwordHash: null },
  });
  userId = user.id;
});

afterAll(cleanup);

function args(theirs: { cdrId: string; total: number }[]) {
  return {
    hubId: HUB,
    kind: "DAILY_CDR" as const,
    periodStart: START,
    periodEnd: END,
    currency: "EUR",
    theirs,
  };
}

describe("суточная сверка итоговых записей", () => {
  it("сошлось — период MATCHED и ни одной строки расхождения", async () => {
    await ourCdr("CDR-1", 17.7);
    await ourCdr("CDR-2", 22.3);

    const { reconciliation, items } = await reconcile(
      args([
        { cdrId: "CDR-1", total: 17.7 },
        { cdrId: "CDR-2", total: 22.3 },
      ]),
      OPEN_ENV,
    );

    expect(reconciliation.status).toBe("MATCHED");
    expect(reconciliation.ourCount).toBe(2);
    expect(reconciliation.theirCount).toBe(2);
    expect(reconciliation.ourTotal.toString()).toBe("40");
    expect(reconciliation.theirTotal.toString()).toBe("40");
    expect(reconciliation.diffCount).toBe(0);
    expect(items).toHaveLength(0);
  });

  it("запись есть у них и нет у нас", async () => {
    await ourCdr("CDR-1", 17.7);

    const { reconciliation, items } = await reconcile(
      args([
        { cdrId: "CDR-1", total: 17.7 },
        { cdrId: "CDR-X", total: 9.5 },
      ]),
      OPEN_ENV,
    );

    expect(reconciliation.status).toBe("MISMATCHED");
    expect(items).toHaveLength(1);
    expect(items[0].cdrId).toBe("CDR-X");
    expect(items[0].kind).toBe("MISSING_OURS");
    expect(items[0].theirTotal?.toString()).toBe("9.5");
    expect(items[0].ourTotal).toBeNull();
    expect(reconciliation.diffTotal.toString()).toBe("9.5");
  });

  it("запись есть у нас и нет у них", async () => {
    await ourCdr("CDR-1", 17.7);
    await ourCdr("CDR-2", 22.3);

    const { items } = await reconcile(args([{ cdrId: "CDR-1", total: 17.7 }]), OPEN_ENV);

    expect(items).toHaveLength(1);
    expect(items[0].cdrId).toBe("CDR-2");
    expect(items[0].kind).toBe("MISSING_THEIRS");
    expect(items[0].ourTotal?.toString()).toBe("22.3");
  });

  it("суммы разошлись — расхождение по модулю", async () => {
    await ourCdr("CDR-1", 17.7);

    const { reconciliation, items } = await reconcile(
      args([{ cdrId: "CDR-1", total: 19.2 }]),
      OPEN_ENV,
    );

    expect(items).toHaveLength(1);
    expect(items[0].kind).toBe("AMOUNT_DIFF");
    expect(items[0].ourTotal?.toString()).toBe("17.7");
    expect(items[0].theirTotal?.toString()).toBe("19.2");
    expect(reconciliation.diffTotal.toString()).toBe("1.5");
  });

  it("окончание сеанса вне периода в сверку не входит", async () => {
    await ourCdr("CDR-1", 17.7);
    await ourCdr("CDR-OLD", 50, new Date("2026-12-18T10:30:00.000Z"));

    const { reconciliation } = await reconcile(args([{ cdrId: "CDR-1", total: 17.7 }]), OPEN_ENV);

    expect(reconciliation.ourCount).toBe(1);
    expect(reconciliation.status).toBe("MATCHED");
  });
});

describe("отчёт по марже", () => {
  it("маржа — то, что водитель заплатил нам сверх итога оператора", async () => {
    const cdr = await ourCdr("CDR-1", 17.7);
    const { session } = await prisma.roamingSession
      .create({
        data: {
          hubId: HUB,
          sessionId: "S-M-1",
          userId,
          evseId: EVSE_ID,
          currency: "EUR",
          holdAmount: 23,
        },
      })
      .then((session) => ({ session }));
    await prisma.roamingHold.create({
      data: {
        sessionRowId: session.id,
        userId,
        idempotencyKey: "reconcile-press-1",
        currency: "EUR",
        amount: 23,
        status: "CAPTURED",
        cdrId: cdr.cdrId,
        capturedAmount: 20.89,
        capturedAt: new Date(),
      },
    });

    const { reconciliation } = await reconcile(args([{ cdrId: "CDR-1", total: 17.7 }]), OPEN_ENV);

    expect(reconciliation.marginTotal.toString()).toBe("3.19");
  });

  it("без списанного холда маржа ноль, а не отрицательная", async () => {
    await ourCdr("CDR-1", 17.7);

    const { reconciliation } = await reconcile(args([{ cdrId: "CDR-1", total: 17.7 }]), OPEN_ENV);

    expect(reconciliation.marginTotal.toString()).toBe("0");
  });
});

describe("повторный прогон", () => {
  it("за те же сутки переписывает итоги, а не заводит второй период", async () => {
    await ourCdr("CDR-1", 17.7);

    const first = await reconcile(args([{ cdrId: "CDR-1", total: 19.2 }]), OPEN_ENV);
    expect(first.reconciliation.status).toBe("MISMATCHED");

    const second = await reconcile(args([{ cdrId: "CDR-1", total: 17.7 }]), OPEN_ENV);

    expect(second.reconciliation.id).toBe(first.reconciliation.id);
    expect(second.reconciliation.status).toBe("MATCHED");
    expect(second.items).toHaveLength(0);
    expect(await prisma.roamingReconciliation.count({ where: { hubId: HUB } })).toBe(1);
    expect(
      await prisma.roamingReconciliationItem.count({
        where: { reconciliationRowId: first.reconciliation.id },
      }),
    ).toBe(0);
  });

  it("два одновременных прогона дают один период", async () => {
    await ourCdr("CDR-1", 17.7);

    const results = await Promise.allSettled([
      reconcile(args([{ cdrId: "CDR-1", total: 17.7 }]), OPEN_ENV),
      reconcile(args([{ cdrId: "CDR-1", total: 17.7 }]), OPEN_ENV),
    ]);

    expect(results.some((r) => r.status === "fulfilled")).toBe(true);
    expect(await prisma.roamingReconciliation.count({ where: { hubId: HUB } })).toBe(1);
  });

  it("закрытый период повторным прогоном не трогается", async () => {
    await ourCdr("CDR-1", 17.7);
    const first = await reconcile(args([{ cdrId: "CDR-1", total: 19.2 }]), OPEN_ENV);
    await prisma.roamingReconciliation.update({
      where: { id: first.reconciliation.id },
      data: { status: "CLOSED", closedAt: new Date() },
    });

    await expect(reconcile(args([{ cdrId: "CDR-1", total: 17.7 }]), OPEN_ENV)).rejects.toThrow();
  });

  it("пишет строку в журнал действий", async () => {
    await ourCdr("CDR-1", 17.7);
    const { reconciliation } = await reconcile(args([{ cdrId: "CDR-1", total: 17.7 }]), OPEN_ENV);

    const row = await prisma.auditLog.findFirst({
      where: { entity: "RoamingReconciliation", entityId: reconciliation.id },
    });
    expect(row).not.toBeNull();
  });

  it("при закрытом гейте сверки нет вовсе", async () => {
    await expect(reconcile(args([]), {})).rejects.toBeInstanceOf(FeatureClosedError);
  });
});
