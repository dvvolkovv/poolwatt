// Выплаты кооператива — ТЗ §21, §16.10, §15. Просьба владельца 2026-12-11:
// система выплат должна быть готова к смарт-контракту.
//
// До этого прогона `recordPayout` считал расклад и не двигал ни одного цента:
// `paidAt` не ставил никто. Здесь проверяется ровно то, чего не было, —
// деньги дошли, дошли один раз, и исполнителя можно заменить.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { FeatureClosedError } from "./gates";
import { payoutReference, payoutStatusFrom } from "./coop-payout";
import {
  createPayout,
  previewPayout,
  readCoopPayouts,
  settlePayout,
  coopTreasuryWallet,
} from "./coop-payout-service";

const PREFIX = "test_cooppayout_";
const ZONE_CODE = "TESTCOOPPAYOUT";

let zoneId: string;
let coopId: string;
let chairId: string;
let memberAId: string;
let memberBId: string;
let strangerId: string;

const PERIOD = {
  periodStart: new Date(Date.UTC(2026, 10, 1)),
  periodEnd: new Date(Date.UTC(2026, 11, 1)),
};

async function wipe() {
  await prisma.coopPayoutAllocation.deleteMany({
    where: { payout: { coop: { name: { startsWith: PREFIX } } } },
  });
  await prisma.coopPayout.deleteMany({ where: { coop: { name: { startsWith: PREFIX } } } });
  await prisma.coopMember.deleteMany({ where: { coop: { name: { startsWith: PREFIX } } } });
  await prisma.cooperative.deleteMany({ where: { name: { startsWith: PREFIX } } });
  await prisma.company.deleteMany({ where: { regNumber: { startsWith: PREFIX } } });
  await prisma.wallet.deleteMany({ where: { zone: { code: ZONE_CODE } } });
}

/** Касса кооператива — кошелёк владельца компании в зоне кооператива. */
async function fundTreasury(amount: number) {
  const wallet = await coopTreasuryWallet(coopId);
  await prisma.wallet.update({
    where: { id: wallet.id },
    data: { fiatBalance: amount.toFixed(2) },
  });
  return wallet;
}

async function fiatOf(userId: string): Promise<number> {
  const wallet = await prisma.wallet.findUnique({
    where: { ownerUserId_zoneId: { ownerUserId: userId, zoneId } },
  });
  return wallet ? Number(wallet.fiatBalance) : 0;
}

beforeAll(async () => {
  await wipe();
  zoneId = (
    await prisma.gridZone.upsert({
      where: { code: ZONE_CODE },
      update: {},
      create: { code: ZONE_CODE, country: "SK", name: "Coop payout zone", currency: "EUR" },
    })
  ).id;

  const user = async (name: string) =>
    (
      await prisma.user.upsert({
        where: { username: `${PREFIX}${name}` },
        update: {},
        create: { username: `${PREFIX}${name}`, passwordHash: "x" },
      })
    ).id;
  chairId = await user("chair");
  memberAId = await user("member_a");
  memberBId = await user("member_b");
  strangerId = await user("stranger");
});

beforeEach(async () => {
  await wipe();
  const company = await prisma.company.create({
    data: {
      legalName: `${PREFIX}company`,
      country: "SK",
      regNumber: `${PREFIX}reg`,
      type: "COOPERATIVE",
      kybStatus: "APPROVED",
      ownerUserId: chairId,
    },
  });
  coopId = (
    await prisma.cooperative.create({
      data: { companyId: company.id, zoneId, name: `${PREFIX}coop` },
    })
  ).id;
  // 70 / 30, оба прошли KYC §24.1 — только такие участвуют в раскладе.
  await prisma.coopMember.createMany({
    data: [
      { coopId, userId: memberAId, shares: 70, status: "ACTIVE", kycVerifiedAt: new Date() },
      { coopId, userId: memberBId, shares: 30, status: "ACTIVE", kycVerifiedAt: new Date() },
    ],
  });
});

afterAll(async () => {
  await wipe();
});

describe("ссылка наряда", () => {
  it("одна и та же при пересчёте и разная у разных членов", () => {
    expect(payoutReference("pay1", "mem1")).toBe(payoutReference("pay1", "mem1"));
    expect(payoutReference("pay1", "mem1")).not.toBe(payoutReference("pay1", "mem2"));
    expect(payoutReference("pay2", "mem1")).not.toBe(payoutReference("pay1", "mem1"));
  });

  it("это 32 байта hex — то, что контракт хранит как bytes32", () => {
    expect(payoutReference("pay1", "mem1")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("не выдаёт ни суммы, ни человека", () => {
    expect(payoutReference("pay1", "mem1")).not.toContain("mem1");
  });
});

describe("состояние выплаты выводится из строк, а не пишется отдельно", () => {
  const paid = (at: Date | null) => ({ amount: 10, paidAt: at });

  it("ничего не выплачено — посчитано", () => {
    expect(payoutStatusFrom([paid(null), paid(null)])).toBe("CALCULATED");
  });

  it("часть выплачена — частично", () => {
    expect(payoutStatusFrom([paid(new Date()), paid(null)])).toBe("PARTIAL");
  });

  it("всё выплачено — выплачено", () => {
    expect(payoutStatusFrom([paid(new Date()), paid(new Date())])).toBe("SETTLED");
  });

  it("нулевые доли не держат выплату в «частично»", () => {
    expect(payoutStatusFrom([paid(new Date()), { amount: 0, paidAt: null }])).toBe("SETTLED");
  });
});

describe("предпросмотр расклада", () => {
  it("показывает, кто сколько получит, до нажатия", async () => {
    const preview = await previewPayout({ coopId, userId: chairId, amount: 100 });
    expect(preview.totalShares).toBe(100);
    expect(preview.rows.map((r) => r.amount).sort((a, b) => b - a)).toEqual([70, 30]);
    expect(preview.allocated).toBe(100);
  });

  it("чужому кооперативу отвечает «не найден»", async () => {
    await expect(previewPayout({ coopId, userId: strangerId, amount: 100 })).rejects.toThrow(
      /not found/i,
    );
  });

  it("говорит, сколько в кассе и хватает ли", async () => {
    await fundTreasury(40);
    const preview = await previewPayout({ coopId, userId: chairId, amount: 100 });
    expect(preview.treasuryAvailable).toBe(40);
    expect(preview.shortfall).toBe(60);
  });
});

describe("выплата кошельком Poolwatt", () => {
  it("деньги уходят из кассы и приходят членам", async () => {
    await fundTreasury(500);
    const payout = await createPayout({
      coopId,
      userId: chairId,
      ...PERIOD,
      amount: 100,
      idempotencyKey: "key-1",
    });

    expect(payout.status).toBe("SETTLED");
    expect(payout.rail).toBe("INTERNAL");
    expect(await fiatOf(memberAId)).toBe(70);
    expect(await fiatOf(memberBId)).toBe(30);
    expect(await fiatOf(chairId)).toBe(400);
    expect(payout.allocations.every((a) => a.paidAt !== null)).toBe(true);
  });

  it("у каждой строки есть ссылка наряда и исполнитель", async () => {
    await fundTreasury(500);
    const payout = await createPayout({
      coopId,
      userId: chairId,
      ...PERIOD,
      amount: 100,
      idempotencyKey: "key-ref",
    });
    for (const a of payout.allocations) {
      expect(a.reference).toMatch(/^[0-9a-f]{64}$/);
      expect(a.rail).toBe("INTERNAL");
      expect(a.settlementRef).toBeTruthy();
    }
  });

  it("оставляет запись в журнале §16.11", async () => {
    await fundTreasury(500);
    const payout = await createPayout({
      coopId,
      userId: chairId,
      ...PERIOD,
      amount: 100,
      idempotencyKey: "key-audit",
    });
    const entries = await prisma.auditLog.findMany({
      where: { entity: "CoopPayout", entityId: payout.id },
    });
    expect(entries.map((e) => e.action)).toContain("coop.payout.settle");
  });

  it("не хватает денег — отказ, и в базе ни выплаты, ни движения", async () => {
    await fundTreasury(40);
    await expect(
      createPayout({ coopId, userId: chairId, ...PERIOD, amount: 100, idempotencyKey: "key-2" }),
    ).rejects.toThrow(/60/);
    expect(await prisma.coopPayout.count({ where: { coopId } })).toBe(0);
    expect(await fiatOf(memberAId)).toBe(0);
    expect(await fiatOf(chairId)).toBe(40);
  });

  it("резерв под заявки биржи не считается свободным (US-06)", async () => {
    const wallet = await fundTreasury(100);
    await prisma.wallet.update({ where: { id: wallet.id }, data: { reservedFiat: "60" } });
    await expect(
      createPayout({ coopId, userId: chairId, ...PERIOD, amount: 100, idempotencyKey: "key-res" }),
    ).rejects.toThrow(/60/);
  });

  it("повтор с тем же ключом не платит дважды", async () => {
    await fundTreasury(500);
    const args = {
      coopId,
      userId: chairId,
      ...PERIOD,
      amount: 100,
      idempotencyKey: "key-3",
    };
    const first = await createPayout(args);
    const second = await createPayout(args);
    expect(second.id).toBe(first.id);
    expect(await fiatOf(memberAId)).toBe(70);
    expect(await fiatOf(chairId)).toBe(400);
  });

  it("два одновременных запроса с одним ключом выплачивают один раз", async () => {
    await fundTreasury(500);
    const args = {
      coopId,
      userId: chairId,
      ...PERIOD,
      amount: 100,
      idempotencyKey: "key-4",
    };
    const results = await Promise.allSettled([createPayout(args), createPayout(args)]);
    const ids = results.flatMap((r) => (r.status === "fulfilled" ? [r.value.id] : []));
    expect(new Set(ids).size).toBe(1);
    expect(await prisma.coopPayout.count({ where: { coopId } })).toBe(1);
    expect(await fiatOf(memberAId)).toBe(70);
    expect(await fiatOf(chairId)).toBe(400);
  });

  it("второй раз за тот же период — отказ", async () => {
    await fundTreasury(500);
    await createPayout({
      coopId,
      userId: chairId,
      ...PERIOD,
      amount: 100,
      idempotencyKey: "key-5a",
    });
    await expect(
      createPayout({ coopId, userId: chairId, ...PERIOD, amount: 50, idempotencyKey: "key-5b" }),
    ).rejects.toThrow(/already/i);
  });

  it("не-ACTIVE член не получает ничего", async () => {
    await prisma.coopMember.updateMany({
      where: { coopId, userId: memberBId },
      data: { status: "PENDING" },
    });
    await fundTreasury(500);
    const payout = await createPayout({
      coopId,
      userId: chairId,
      ...PERIOD,
      amount: 100,
      idempotencyKey: "key-6",
    });
    expect(payout.allocations).toHaveLength(1);
    expect(await fiatOf(memberBId)).toBe(0);
    expect(await fiatOf(memberAId)).toBe(100);
  });

  it("член без паёв получает ноль и не мешает остальным", async () => {
    await prisma.coopMember.updateMany({
      where: { coopId, userId: memberBId },
      data: { shares: 0 },
    });
    await fundTreasury(500);
    const payout = await createPayout({
      coopId,
      userId: chairId,
      ...PERIOD,
      amount: 100,
      idempotencyKey: "key-7",
    });
    expect(payout.status).toBe("SETTLED");
    expect(await fiatOf(memberAId)).toBe(100);
    expect(await fiatOf(memberBId)).toBe(0);
  });

  it("чужой кооператив не выплачивает", async () => {
    await fundTreasury(500);
    await expect(
      createPayout({
        coopId,
        userId: strangerId,
        ...PERIOD,
        amount: 100,
        idempotencyKey: "key-8",
      }),
    ).rejects.toThrow(/not found/i);
  });
});

describe("расклад без исполнения и доисполнение", () => {
  it("можно посчитать, не выплачивая", async () => {
    await fundTreasury(500);
    const payout = await createPayout({
      coopId,
      userId: chairId,
      ...PERIOD,
      amount: 100,
      settle: false,
      idempotencyKey: "key-9",
    });
    expect(payout.status).toBe("CALCULATED");
    expect(await fiatOf(memberAId)).toBe(0);
    expect(await fiatOf(chairId)).toBe(500);
  });

  it("доисполнение платит один раз, повтор ничего не добавляет", async () => {
    await fundTreasury(500);
    const payout = await createPayout({
      coopId,
      userId: chairId,
      ...PERIOD,
      amount: 100,
      settle: false,
      idempotencyKey: "key-10",
    });
    const settled = await settlePayout({ coopId, userId: chairId, payoutId: payout.id });
    expect(settled.status).toBe("SETTLED");
    expect(await fiatOf(memberAId)).toBe(70);

    const again = await settlePayout({ coopId, userId: chairId, payoutId: payout.id });
    expect(again.status).toBe("SETTLED");
    expect(await fiatOf(memberAId)).toBe(70);
    expect(await fiatOf(chairId)).toBe(400);
  });

  it("касса опустела между расчётом и доплатой — отказ, а не минус", async () => {
    await fundTreasury(500);
    const payout = await createPayout({
      coopId,
      userId: chairId,
      ...PERIOD,
      amount: 100,
      settle: false,
      idempotencyKey: "key-drained",
    });
    // Между расчётом и доплатой касса ушла на заявки биржи.
    await fundTreasury(30);

    await expect(
      settlePayout({ coopId, userId: chairId, payoutId: payout.id }),
    ).rejects.toThrow(/70/);
    expect(await fiatOf(chairId)).toBe(30);
    expect(await fiatOf(memberAId)).toBe(0);
    const unchanged = await prisma.coopPayout.findUniqueOrThrow({ where: { id: payout.id } });
    expect(unchanged.status).toBe("CALCULATED");
  });

  it("два одновременных доисполнения платят один раз", async () => {
    await fundTreasury(500);
    const payout = await createPayout({
      coopId,
      userId: chairId,
      ...PERIOD,
      amount: 100,
      settle: false,
      idempotencyKey: "key-11",
    });
    await Promise.allSettled([
      settlePayout({ coopId, userId: chairId, payoutId: payout.id }),
      settlePayout({ coopId, userId: chairId, payoutId: payout.id }),
    ]);
    expect(await fiatOf(memberAId)).toBe(70);
    expect(await fiatOf(memberBId)).toBe(30);
    expect(await fiatOf(chairId)).toBe(400);
  });
});

describe("исполнитель-смарт-контракт закрыт гейтом", () => {
  it("отказывает и не двигает ни расклад, ни деньги", async () => {
    await fundTreasury(500);
    await expect(
      createPayout({
        coopId,
        userId: chairId,
        ...PERIOD,
        amount: 100,
        rail: "CONTRACT",
        idempotencyKey: "key-12",
      }),
    ).rejects.toThrow(FeatureClosedError);
    expect(await prisma.coopPayout.count({ where: { coopId } })).toBe(0);
    expect(await fiatOf(chairId)).toBe(500);
  });
});

describe("список выплат председателю", () => {
  it("показывает период, сумму, исполнителя и состояние", async () => {
    await fundTreasury(500);
    await createPayout({
      coopId,
      userId: chairId,
      ...PERIOD,
      amount: 100,
      idempotencyKey: "key-13",
    });
    const list = await readCoopPayouts(coopId, chairId);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({
      incomeAmount: 100,
      currency: "EUR",
      rail: "INTERNAL",
      status: "SETTLED",
      paidCount: 2,
      memberCount: 2,
    });
  });

  it("чужому — «не найден»", async () => {
    await expect(readCoopPayouts(coopId, strangerId)).rejects.toThrow(/not found/i);
  });
});
