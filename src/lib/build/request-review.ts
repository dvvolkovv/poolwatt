// Решение оператора платформы по заявке о строительстве — ТЗ §50.
//
// До 2026-12-09 состояния были выписаны внутри админского серверного
// действия, и `PATCH /v1/admin/build-requests/{id}` переспросить их было
// нечем.
//
// Записка обязательна там, где решение меняет жизнь хозяина дома: «свели с
// исполнителем» и «отменено». У «выполнено» её не требуем: это итог, а не
// новость.

import type { BuildRequestStatus } from "@prisma/client";
import type { BuildRequest } from "@prisma/client";
import type { TxLog } from "@/lib/audit/tx-log";
import { prisma } from "@/lib/prisma";

export class BuildReviewError extends Error {}

const ALLOWED: Record<BuildRequestStatus, BuildRequestStatus[]> = {
  OPEN: ["MATCHED", "CANCELLED"],
  MATCHED: ["FULFILLED", "CANCELLED"],
  FULFILLED: [],
  CANCELLED: [],
};

const NOTE_REQUIRED: BuildRequestStatus[] = ["MATCHED", "CANCELLED"];

export async function reviewBuildRequest(
  id: string,
  operatorUserId: string,
  input: { status: BuildRequestStatus; note?: string | null },
  log?: TxLog<BuildRequest>,
) {
  const existing = await prisma.buildRequest.findUnique({
    where: { id },
    select: { id: true, status: true },
  });
  if (!existing) throw new BuildReviewError("Request not found");

  if (!ALLOWED[existing.status].includes(input.status)) {
    throw new BuildReviewError(`Invalid transition ${existing.status} → ${input.status}`);
  }

  const note = input.note?.trim();
  if (NOTE_REQUIRED.includes(input.status) && !note) {
    throw new BuildReviewError("note: Required for this transition");
  }

  // Решение и строка журнала администраторов — одной транзакцией (ред. 7 §2);
  // письмо хозяину дома уходит после неё.
  const updated = await prisma.$transaction(async (tx) => {
    const row = await tx.buildRequest.update({
      where: { id },
      data: {
        status: input.status,
        adminNote: note ?? null,
        statusChangedAt: new Date(),
        statusChangedById: operatorUserId,
      },
    });
    if (log) await log(tx, row);
    return row;
  });

  // Хозяин дома узнаёт решение. Письмо никогда не отменяет решение.
  try {
    const { sendBuildRequestStatusChangedToOwner } = await import(
      "@/lib/resend-build-request"
    );
    await sendBuildRequestStatusChangedToOwner(updated.id, updated.status, updated.userId);
  } catch (err) {
    console.error("[build-request] owner notification failed:", err);
  }

  return updated;
}
