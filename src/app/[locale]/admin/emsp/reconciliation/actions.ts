"use server";

// Две правки сверки роуминга — задача 1.2.5. Обе с правом ADMIN и обе пишут
// строку `AdminAuditLog` (ред. 7 §2): сверка — это деньги, и «кто прогнал» с
// «кто подписал» должны остаться в журнале.
//
// Строка журнала пишется **в той же транзакции**, что и само действие
// (`recordAdminAction(entry, tx)`): ради этого `reconcile` получил довод
// транзакции. Долг «атомарность» ред. 7 §2 этим местом не растёт — упала
// запись, откатилось и действие.

import { revalidatePath } from "next/cache";

import { adminFromAction, recordAdminAction } from "@/lib/audit/admin-log";
import { auth } from "@/lib/auth";
import {
  parseTheirList,
  TheirListError,
} from "@/lib/emsp/reconciliation-view";
import { PRIMARY_HUB_ID } from "@/lib/emsp/hubs";
import { reconcile } from "@/lib/emsp/reconciliation";
import { prisma } from "@/lib/prisma";
import { errorForLog, publicErrorMessage } from "@/lib/public-error";

const DAY = 24 * 60 * 60 * 1000;

export type RunResult =
  | { ok: true; periodId: string; diffCount: number }
  | { ok: false; error: string };

export type CloseResult = { ok: true } | { ok: false; error: string };

function monthEnd(start: Date): Date {
  return new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
}

/**
 * Сверить период по перечню, который человек взял с портала хаба.
 *
 * Чисел чужой стороны мы не выдумываем ни одного: их вводит тот, у кого портал
 * открыт. При закрытом гейте `reconcile` отказывает сам — и это правильно:
 * сверять нечего, пока обменов не было.
 */
export async function runRoamingReconciliation(input: {
  kind: "DAILY_CDR" | "MONTHLY_INVOICE";
  periodStart: string;
  theirList: string;
}): Promise<RunResult> {
  const session = await auth();
  if (!session?.user) return { ok: false, error: "Not authenticated." };
  if (session.user.role !== "ADMIN") return { ok: false, error: "Operators only." };

  const start = new Date(`${input.periodStart}T00:00:00.000Z`);
  if (Number.isNaN(start.getTime())) {
    return { ok: false, error: "Начало периода не разобрано." };
  }

  try {
    const theirs = parseTheirList(input.theirList);
    const actor = await adminFromAction(session.user.id);

    const outcome = await prisma.$transaction(async (tx) => {
      const result = await reconcile(
        {
          hubId: PRIMARY_HUB_ID,
          kind: input.kind,
          periodStart: start,
          // Суточная сверка — сутки, месячная — календарный месяц от того же дня.
          periodEnd:
            input.kind === "DAILY_CDR" ? new Date(start.getTime() + DAY) : monthEnd(start),
          theirs,
        },
        process.env,
        tx,
      );

      await recordAdminAction(
        {
          actor,
          action: "roaming.reconciliation.run",
          targetType: "RoamingReconciliation",
          targetId: result.reconciliation.id,
          details: {
            kind: input.kind,
            periodStart: start.toISOString(),
            theirCount: theirs.length,
            diffCount: result.reconciliation.diffCount,
            status: result.reconciliation.status,
          },
        },
        tx,
      );

      return result;
    });

    revalidatePath("/[locale]/admin/emsp/reconciliation", "page");
    return {
      ok: true,
      periodId: outcome.reconciliation.id,
      diffCount: outcome.reconciliation.diffCount,
    };
  } catch (err) {
    if (err instanceof TheirListError) return { ok: false, error: err.message };
    console.error("[roaming-recon] прогон не удался", errorForLog(err));
    return { ok: false, error: publicErrorMessage(err, "Сверка не прогналась.") };
  }
}

/**
 * Закрыть период — подпись под цифрами. После закрытия повторный прогон его не
 * правит, и это уже умеет `reconcile`: `ReconciliationClosedError`.
 */
export async function closeRoamingReconciliation(periodId: string): Promise<CloseResult> {
  const session = await auth();
  if (!session?.user) return { ok: false, error: "Not authenticated." };
  if (session.user.role !== "ADMIN") return { ok: false, error: "Operators only." };

  try {
    const actor = await adminFromAction(session.user.id);
    await prisma.$transaction(async (tx) => {
      const row = await tx.roamingReconciliation.findUnique({ where: { id: periodId } });
      if (!row) throw new Error("Периода нет.");
      // Закрытый период закрывать второй раз нечего, но строка журнала всё
      // равно пишется: «кто-то нажал закрытие» — это тоже событие.
      const closed =
        row.status === "CLOSED"
          ? row
          : await tx.roamingReconciliation.update({
              where: { id: periodId },
              data: { status: "CLOSED", closedAt: new Date() },
            });

      await recordAdminAction(
        {
          actor,
          action: "roaming.reconciliation.close",
          targetType: "RoamingReconciliation",
          targetId: closed.id,
          details: {
            kind: closed.kind,
            periodStart: closed.periodStart.toISOString(),
            alreadyClosed: row.status === "CLOSED",
            diffCount: closed.diffCount,
            diffTotal: closed.diffTotal.toString(),
            marginTotal: closed.marginTotal.toString(),
          },
        },
        tx,
      );
    });

    revalidatePath("/[locale]/admin/emsp/reconciliation", "page");
    return { ok: true };
  } catch (err) {
    console.error("[roaming-recon] период не закрылся", errorForLog(err));
    return { ok: false, error: publicErrorMessage(err, "Период не закрылся.") };
  }
}
