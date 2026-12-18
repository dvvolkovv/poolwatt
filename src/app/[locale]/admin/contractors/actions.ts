"use server";

// Решение оператора платформы по подрядчику — ТЗ §50, §9.
//
// Правило живёт в `src/lib/contractors/contractor-review.ts`: его же зовёт
// `PATCH /v1/admin/contractors/{id}`.

import { revalidatePath } from "next/cache";
import type { ContractorStatus } from "@prisma/client";
import { auth } from "@/lib/auth";
import { ContractorReviewError, reviewContractor } from "@/lib/contractors/contractor-review";
import { adminFromAction, recordAdminAction } from "@/lib/audit/admin-log";
import { prisma } from "@/lib/prisma";

export type AdminActionResult = {
  ok: boolean;
  fieldErrors?: Record<string, string>;
  formError?: string;
};

export async function adminSetContractorStatus(
  id: string,
  status: ContractorStatus,
  adminNote: string,
): Promise<AdminActionResult> {
  const session = await auth();
  if (!session?.user || session.user.role !== "ADMIN") {
    return { ok: false, formError: "Admin only" };
  }

  const before = await prisma.contractor.findUnique({ where: { id } });
  let after: unknown;
  try {
    const actor = await adminFromAction(session.user.id);
    after = await reviewContractor(
      id,
      session.user.id,
      { status, note: adminNote },
      (tx, row) =>
        recordAdminAction(
          {
            actor,
            action: "contractor.status.set",
            targetType: "Contractor",
            targetId: id,
            before,
            after: row,
          },
          tx,
        ),
    );
  } catch (err) {
    if (err instanceof ContractorReviewError) {
      // «note: текст» из сервиса — это подпись под полем формы, а поле в
      // форме называется `adminNote`.
      const match = /^note: (.+)$/.exec(err.message);
      return match
        ? { ok: false, fieldErrors: { adminNote: match[1] } }
        : { ok: false, formError: err.message };
    }
    throw err;
  }

  revalidatePath("/[locale]/admin/contractors", "page");
  revalidatePath(`/[locale]/admin/contractors/${id}`, "page");
  revalidatePath(`/[locale]/me/contractor/${id}`, "page");
  return { ok: true };
}
