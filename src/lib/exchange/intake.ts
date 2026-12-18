// Журнал приёма заявок с групповой фиксацией — §17.
//
// Зачем он нужен. Матчинг ушёл из транзакции в память (`book.ts`), и заявку
// больше не делает долговечной сама вставка строки `Order`. Делает её этот
// журнал: приём отвечает клиенту только после того, как **пачка** с его
// заявкой записана. Пачкой, а не строкой: строка на заявку — это снова одна
// транзакция на заявку, то самое узкое место, от которого уходим.
//
// Один писатель на зону. Номера `seq` раздаются из памяти по порядку, поэтому
// двух журналов одной зоны быть не должно: второй начнёт раздавать те же
// номера и упрётся в уникальный индекс. Это нарочно — пусть лучше упрётся.

import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";

/** Что именно просили. Ровно то, что нужно матчеру и расчёту, и ничего сверх. */
export interface IntakeEntry {
  side: "BUY" | "SELL";
  type: "MARKET" | "LIMIT";
  amountKwh: number;
  limitPrice: number | null;
  walletId: string;
  userId: string;
  intervalStart: string | null;
  idempotencyKey: string | null;
}

export interface IntakeOptions {
  /** С какого номера продолжать. На пустой зоне — 1, иначе `nextSeq`. */
  startSeq: number;
  /** Сколько заявок пишется одним обращением. */
  batchSize?: number;
  /** Сколько миллисекунд ждать, пока пачка наберётся. */
  waitMs?: number;
}

const DEFAULT_BATCH = 500;
const DEFAULT_WAIT_MS = 5;

/** С какого номера продолжать журнал этой зоны после перезапуска. */
export async function nextSeq(zoneId: string): Promise<number> {
  const last = await prisma.orderIntake.findFirst({
    where: { zoneId },
    orderBy: { seq: "desc" },
    select: { seq: true },
  });
  return (last?.seq ?? 0) + 1;
}

interface Waiting {
  seq: number;
  entry: IntakeEntry;
  resolve: (seq: number) => void;
  reject: (err: unknown) => void;
}

export class IntakeJournal {
  private readonly batchSize: number;
  private readonly waitMs: number;
  private seq: number;
  private queue: Waiting[] = [];
  private timer: NodeJS.Timeout | null = null;
  private inFlight: Promise<void> = Promise.resolve();
  private closed = false;
  /** Сколько раз журнал обращался к базе. Смотрят тесты. */
  flushes = 0;

  constructor(
    readonly zoneId: string,
    options: IntakeOptions,
  ) {
    this.seq = options.startSeq;
    this.batchSize = options.batchSize ?? DEFAULT_BATCH;
    this.waitMs = options.waitMs ?? DEFAULT_WAIT_MS;
  }

  /**
   * Записать заявку. Обещание сбывается, когда пачка с ней легла в базу —
   * раньше отвечать клиенту «принято» нельзя.
   */
  append(entry: IntakeEntry): Promise<number> {
    // Отказ, а не брошенное исключение: приём заявки — это всегда обещание, и
    // звонящий его ждёт, а не оборачивает в try.
    if (this.closed) return Promise.reject(new Error("Intake journal is closed"));
    return this.enqueue(entry).written;
  }

  /**
   * То же, но номер отдаётся **сразу**, не дожидаясь записи.
   *
   * Матчеру это нужно для порядка действий: все изменения книги и резервов он
   * обязан сделать в одном синхронном куске, иначе вторая заявка, пришедшая
   * пока первая ждёт диск, увидит нетронутые резервы и продаст те же кВт·ч
   * второй раз. Номер нужен ему в этом же куске.
   */
  enqueue(entry: IntakeEntry): { seq: number; written: Promise<number> } {
    if (this.closed) {
      return {
        seq: -1,
        written: Promise.reject(new Error("Intake journal is closed")),
      };
    }
    const seq = this.seq;
    this.seq += 1;

    const written = new Promise<number>((resolve, reject) => {
      this.queue.push({ seq, entry, resolve, reject });
      if (this.queue.length >= this.batchSize) {
        void this.flush();
        return;
      }
      if (!this.timer) {
        this.timer = setTimeout(() => {
          this.timer = null;
          void this.flush();
        }, this.waitMs);
      }
    });
    return { seq, written };
  }

  /** Записать накопленное немедленно. */
  async flush(): Promise<void> {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const batch = this.queue;
    if (batch.length === 0) return this.inFlight;
    this.queue = [];

    // Пачки пишутся по очереди: номера в журнале должны ложиться по порядку,
    // а две одновременные вставки дали бы дыру, которую расчёт прочёл бы как
    // «дальше ничего нет».
    this.inFlight = this.inFlight.then(async () => {
      this.flushes += 1;
      try {
        await prisma.orderIntake.createMany({
          data: batch.map((item) => ({
            zoneId: this.zoneId,
            seq: item.seq,
            payload: item.entry as unknown as Prisma.InputJsonValue,
          })),
        });
        for (const item of batch) item.resolve(item.seq);
      } catch (err) {
        // Не записалось — значит не принято. Клиенту отказ, а не молчание.
        for (const item of batch) item.reject(err);
      }
    });
    return this.inFlight;
  }

  /**
   * Дописать к заявке, чем кончился её матчинг. Отдельным обращением и без
   * пачки: исход нужен для разбора, а не для приёма, и ждать его никто не
   * должен.
   */
  async recordOutcome(seq: number, outcome: Record<string, unknown>): Promise<void> {
    await prisma.orderIntake.updateMany({
      where: { zoneId: this.zoneId, seq },
      data: { outcome: outcome as unknown as Prisma.InputJsonValue },
    });
  }

  /** Дописать всё и больше не принимать. */
  async close(): Promise<void> {
    this.closed = true;
    await this.flush();
    await this.inFlight;
  }
}
