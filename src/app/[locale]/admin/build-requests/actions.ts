"use server";

// Решение оператора платформы по заявке о строительстве — ТЗ §50.
//
// Правило живёт в `src/lib/build/request-review.ts`: его же зовёт
// `PATCH /v1/admin/build-requests/{id}`.

import { revalidatePath } from "next/cache";
import type { BuildRequestStatus } from "@prisma/client";
import { auth } from "@/lib/auth";
import { BuildReviewError, reviewBuildRequest } from "@/lib/build/request-review";
import { adminFromAction, recordAdminAction } from "@/lib/audit/admin-log";
import { prisma } from "@/lib/prisma";

export type AdminActionResult = {
  ok: boolean;
  fieldErrors?: Record<string, string>;
  formError?: string;
};

export async function adminSetBuildRequestStatus(
  id: string,
  status: BuildRequestStatus,
  adminNote?: string,
): Promise<AdminActionResult> {
  const session = await auth();
  if (!session?.user || session.user.role !== "ADMIN") {
    return { ok: false, formError: "Admin only" };
  }

  // «До» читается здесь, а не в сервисе: сервис общий с `/v1/admin`, а
  // журнал пишет тот, кто знает, откуда пришёл запрос.
  const before = await prisma.buildRequest.findUnique({ where: { id } });
  let after: unknown;
  try {
    const actor = await adminFromAction(session.user.id);
    after = await reviewBuildRequest(
      id,
      session.user.id,
      { status, note: adminNote ?? null },
      (tx, row) =>
        recordAdminAction(
          {
            actor,
            action: "build-request.status.set",
            targetType: "BuildRequest",
            targetId: id,
            before,
            after: row,
          },
          tx,
        ),
    );
  } catch (err) {
    if (err instanceof BuildReviewError) {
      const match = /^note: (.+)$/.exec(err.message);
      return match
        ? { ok: false, fieldErrors: { adminNote: match[1] } }
        : { ok: false, formError: err.message };
    }
    throw err;
  }

  revalidatePath("/[locale]/admin/build-requests", "page");
  revalidatePath(`/[locale]/admin/build-requests/${id}`, "page");
  revalidatePath(`/[locale]/me/build-requests/${id}`, "page");
  return { ok: true };
}
