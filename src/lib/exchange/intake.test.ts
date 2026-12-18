import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";

import { IntakeJournal, nextSeq } from "./intake";

const ZONE = "INTAKETEST";
let zoneId = "";

const entry = (price: number) => ({
  side: "BUY" as const,
  type: "LIMIT" as const,
  amountKwh: 1,
  limitPrice: price,
  walletId: "w-1",
  userId: "u-1",
  intervalStart: null,
  idempotencyKey: null,
});

async function cleanup() {
  await prisma.orderIntake.deleteMany({ where: { zone: { code: ZONE } } });
  await prisma.gridZone.deleteMany({ where: { code: ZONE } });
}

beforeAll(async () => {
  await cleanup();
  zoneId = (
    await prisma.gridZone.create({
      data: {
        code: ZONE,
        country: "SK",
        name: "intake test zone",
        currency: "EUR",
        intervalMinutes: 60,
      },
    })
  ).id;
});

afterAll(async () => {
  await cleanup();
});

beforeEach(async () => {
  await prisma.orderIntake.deleteMany({ where: { zoneId } });
});

describe("журнал приёма", () => {
  it("принятая заявка лежит в базе к моменту, когда приём ответил", async () => {
    const journal = new IntakeJournal(zoneId, { startSeq: 1 });
    const seq = await journal.append(entry(0.2));

    expect(seq).toBe(1);
    const row = await prisma.orderIntake.findFirstOrThrow({ where: { zoneId, seq } });
    expect(row.payload).toMatchObject({ side: "BUY", amountKwh: 1, limitPrice: 0.2 });
    expect(row.settledAt).toBeNull();
    await journal.close();
  });

  it("номера идут подряд и не повторяются", async () => {
    const journal = new IntakeJournal(zoneId, { startSeq: 1 });
    const seqs = await Promise.all([0.2, 0.21, 0.22, 0.23].map((p) => journal.append(entry(p))));
    expect(seqs).toEqual([1, 2, 3, 4]);

    const rows = await prisma.orderIntake.findMany({ where: { zoneId }, orderBy: { seq: "asc" } });
    expect(rows.map((r) => r.seq)).toEqual([1, 2, 3, 4]);
    await journal.close();
  });

  it("пачка пишется одним обращением, а не строкой на заявку", async () => {
    const journal = new IntakeJournal(zoneId, { startSeq: 1 });
    const all = Promise.all(Array.from({ length: 300 }, (_, i) => journal.append(entry(0.2))));
    await all;

    expect(await prisma.orderIntake.count({ where: { zoneId } })).toBe(300);
    // 300 заявок, записанных по одной, — это 300 обращений. Групповая фиксация
    // обязана уложить их в единицы: ради этого журнал и существует.
    expect(journal.flushes).toBeLessThan(10);
    await journal.close();
  });

  it("пачка не ждёт таймера, когда набралась целиком", async () => {
    const journal = new IntakeJournal(zoneId, { startSeq: 1, batchSize: 50, waitMs: 10_000 });
    const started = Date.now();
    await Promise.all(Array.from({ length: 50 }, () => journal.append(entry(0.2))));
    // Если бы полная пачка ждала таймер, тест стоял бы десять секунд.
    expect(Date.now() - started).toBeLessThan(2000);
    expect(await prisma.orderIntake.count({ where: { zoneId } })).toBe(50);
    await journal.close();
  });

  it("номер переживает перезапуск: новый журнал продолжает счёт", async () => {
    const first = new IntakeJournal(zoneId, { startSeq: 1 });
    await first.append(entry(0.2));
    await first.append(entry(0.21));
    await first.close();

    const second = new IntakeJournal(zoneId, { startSeq: await nextSeq(zoneId) });
    expect(await second.append(entry(0.22))).toBe(3);
    await second.close();

    const rows = await prisma.orderIntake.findMany({ where: { zoneId }, orderBy: { seq: "asc" } });
    expect(rows.map((r) => r.seq)).toEqual([1, 2, 3]);
  });

  it("пустой журнал начинает с единицы", async () => {
    expect(await nextSeq(zoneId)).toBe(1);
  });

  it("закрытый журнал заявок больше не принимает", async () => {
    const journal = new IntakeJournal(zoneId, { startSeq: 1 });
    await journal.close();
    await expect(journal.append(entry(0.2))).rejects.toThrow(/closed/i);
  });

  it("исход матчинга дописывается к той же строке журнала", async () => {
    const journal = new IntakeJournal(zoneId, { startSeq: 1 });
    const seq = await journal.append(entry(0.2));
    await journal.recordOutcome(seq, { filledKwh: 1, fills: 1, rejectReason: null });

    const row = await prisma.orderIntake.findFirstOrThrow({ where: { zoneId, seq } });
    expect(row.outcome).toMatchObject({ filledKwh: 1, fills: 1 });
    await journal.close();
  });

  // §17 говорит про 5000 заявок в секунду на зону. Журнал — первая настоящая
  // граница после памяти: он пишет на диск. Порог вдвое ниже требования,
  // чтобы тест не падал от шума соседних процессов на машине.
  it("держит больше 2500 заявок в секунду на запись", async () => {
    const journal = new IntakeJournal(zoneId, { startSeq: 1 });
    const orders = 3000;
    const started = process.hrtime.bigint();
    await Promise.all(Array.from({ length: orders }, () => journal.append(entry(0.2))));
    const seconds = Number(process.hrtime.bigint() - started) / 1e9;
    await journal.close();

    expect(await prisma.orderIntake.count({ where: { zoneId } })).toBe(orders);
    expect(orders / seconds).toBeGreaterThan(2500);
  });
});
