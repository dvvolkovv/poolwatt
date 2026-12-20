// Сверка — результат 4 этапа 1 единого ТЗ, строка «сверка» в перечне таблиц, и
// требование платёжного контура: «ежедневно CDR с порталом хаба; ежемесячно
// счёт хаба/CPO с суммой CDR; отчёт по марже».
//
// Что здесь решено и почему:
//
//   * **период считается по окончанию сеанса, а не по времени доставки.**
//     Доставка у сторон разная — хаб присылает итог когда угодно, портал
//     показывает свой список по своим часам; окончание сеанса одно и то же у
//     всех. Сверка по доставке давала бы расхождение на каждой границе суток,
//     которого на самом деле нет;
//   * **расхождение считается по модулю.** Нас интересует величина спора, а не
//     его знак: пятнадцать евро в нашу пользу — такой же повод разбираться, как
//     пятнадцать в их;
//   * **маржа берётся из списанного холда**, а не из наценки в снимке расчёта.
//     Наценку водитель видел, а заплатил он то, что списано по итоговой записи,
//     и бухгалтерию интересует второе;
//   * **закрытый период не трогается.** Закрытие — подпись под цифрами;
//     переписать её новым прогоном значит потерять то, что подписали.

import {
  Prisma,
  type PrismaClient,
  type RoamingReconciliation,
  type RoamingReconciliationItem,
} from "@prisma/client";

import { writeAudit } from "@/lib/exchange/audit";
import { assertHubRoamingOpen } from "@/lib/exchange/gates";
import { prisma } from "@/lib/prisma";

type Env = Record<string, string | undefined>;
type Db = PrismaClient | Prisma.TransactionClient;

const ZERO = new Prisma.Decimal(0);

/** Закрытый период правке не подлежит. */
export class ReconciliationClosedError extends Error {}

/** Строка чужой стороны: портала хаба или счёта оператора. */
export type TheirRecord = {
  cdrId: string;
  total: number | string;
};

export type ReconcileInput = {
  hubId: string;
  kind: "DAILY_CDR" | "MONTHLY_INVOICE";
  periodStart: Date;
  periodEnd: Date;
  currency?: string;
  theirs: TheirRecord[];
  note?: string | null;
};

export type ReconcileResult = {
  reconciliation: RoamingReconciliation;
  items: RoamingReconciliationItem[];
};

type Discrepancy = {
  cdrId: string;
  kind: "MISSING_OURS" | "MISSING_THEIRS" | "AMOUNT_DIFF";
  ourTotal: Prisma.Decimal | null;
  theirTotal: Prisma.Decimal | null;
};

/**
 * Сличить наш перечень итоговых записей с чужим за период. Всё — в одной
 * транзакции: период, его строки расхождения и запись в журнал. Иначе бывает
 * период с итогами от одного прогона и строками от другого.
 *
 * Чужую транзакцию принимает третьим доводом — чтобы действие админки положило
 * свою строку `AdminAuditLog` в ту же транзакцию, а не после неё (ред. 7 §2,
 * «атомарность»). Без довода открывает свою.
 */
export async function reconcile(
  input: ReconcileInput,
  env: Env = process.env,
  outerTx?: Db,
): Promise<ReconcileResult> {
  assertHubRoamingOpen(env);

  const currency = input.currency ?? "EUR";

  const run = async (tx: Db): Promise<ReconcileResult> => {
    const existing = await tx.roamingReconciliation.findUnique({
      where: {
        hubId_kind_periodStart: {
          hubId: input.hubId,
          kind: input.kind,
          periodStart: input.periodStart,
        },
      },
    });
    if (existing?.status === "CLOSED") {
      throw new ReconciliationClosedError(
        `Период ${input.kind} с ${input.periodStart.toISOString()} закрыт: прогон его не правит`,
      );
    }

    const ours = await tx.roamingCdr.findMany({
      where: {
        hubId: input.hubId,
        endedAt: { gte: input.periodStart, lt: input.periodEnd },
      },
      select: { cdrId: true, cpoTotal: true },
    });

    const ourById = new Map(ours.map((row) => [row.cdrId, row.cpoTotal]));
    const theirById = new Map(
      input.theirs.map((row) => [row.cdrId, new Prisma.Decimal(row.total)]),
    );

    const discrepancies: Discrepancy[] = [];

    for (const [cdrId, theirTotal] of theirById) {
      const ourTotal = ourById.get(cdrId);
      if (!ourTotal) {
        discrepancies.push({ cdrId, kind: "MISSING_OURS", ourTotal: null, theirTotal });
        continue;
      }
      if (!ourTotal.equals(theirTotal)) {
        discrepancies.push({ cdrId, kind: "AMOUNT_DIFF", ourTotal, theirTotal });
      }
    }
    for (const [cdrId, ourTotal] of ourById) {
      if (!theirById.has(cdrId)) {
        discrepancies.push({ cdrId, kind: "MISSING_THEIRS", ourTotal, theirTotal: null });
      }
    }

    const ourTotalSum = ours.reduce((a, row) => a.plus(row.cpoTotal), ZERO);
    const theirTotalSum = [...theirById.values()].reduce((a, v) => a.plus(v), ZERO);
    const diffTotal = discrepancies.reduce(
      (a, d) => a.plus((d.ourTotal ?? ZERO).minus(d.theirTotal ?? ZERO).abs()),
      ZERO,
    );

    // Маржа — что списано с водителя по этим записям сверх итога оператора.
    const holds = ourById.size
      ? await tx.roamingHold.findMany({
          where: { status: "CAPTURED", cdrId: { in: [...ourById.keys()] } },
          select: { capturedAmount: true, extraAmount: true },
        })
      : [];
    const paid = holds.reduce(
      (a, h) => a.plus(h.capturedAmount ?? ZERO).plus(h.extraAmount ?? ZERO),
      ZERO,
    );
    // Без списанного холда платежа ещё не было: маржа ноль, а не минус итог CPO.
    const marginTotal = paid.isZero() ? ZERO : paid.minus(ourTotalSum);

    const data = {
      periodEnd: input.periodEnd,
      status: discrepancies.length === 0 ? ("MATCHED" as const) : ("MISMATCHED" as const),
      currency,
      ourCount: ours.length,
      ourTotal: ourTotalSum,
      theirCount: theirById.size,
      theirTotal: theirTotalSum,
      diffCount: discrepancies.length,
      diffTotal,
      marginTotal,
      note: input.note ?? null,
    };

    const reconciliation = await tx.roamingReconciliation.upsert({
      where: {
        hubId_kind_periodStart: {
          hubId: input.hubId,
          kind: input.kind,
          periodStart: input.periodStart,
        },
      },
      create: {
        hubId: input.hubId,
        kind: input.kind,
        periodStart: input.periodStart,
        ...data,
      },
      update: data,
    });

    // Строки прошлого прогона убираются целиком: расхождение, которое ушло,
    // не должно остаться висеть в периоде.
    await tx.roamingReconciliationItem.deleteMany({
      where: { reconciliationRowId: reconciliation.id },
    });

    const items: RoamingReconciliationItem[] = [];
    for (const d of discrepancies) {
      items.push(
        await tx.roamingReconciliationItem.create({
          data: {
            reconciliationRowId: reconciliation.id,
            cdrId: d.cdrId,
            kind: d.kind,
            ourTotal: d.ourTotal,
            theirTotal: d.theirTotal,
          },
        }),
      );
    }

    await writeAudit(tx, {
      actor: "system:roaming",
      entity: "RoamingReconciliation",
      entityId: reconciliation.id,
      action: "roaming.reconciliation.run",
      after: {
        hubId: input.hubId,
        kind: input.kind,
        periodStart: input.periodStart.toISOString(),
        status: reconciliation.status,
        ourCount: reconciliation.ourCount,
        theirCount: reconciliation.theirCount,
        diffCount: reconciliation.diffCount,
        diffTotal: reconciliation.diffTotal.toString(),
        marginTotal: reconciliation.marginTotal.toString(),
      },
    });

    return { reconciliation, items };
  };

  return outerTx ? run(outerTx) : prisma.$transaction((tx) => run(tx));
}
