// PATCH /v1/admin/contractors/{id} — ТЗ §50, §9, O-7.
//
// Решение по заявке подрядчика. Записка обязательна у любого решения:
// отказавшему нужно знать почему, одобренному — чем он подошёл. Правило в
// `src/lib/contractors/contractor-review.ts`, его же зовёт страница.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, forbidden, ok, operatorUser, parseBody } from "@/lib/exchange/api";
import { ContractorReviewError, reviewContractor } from "@/lib/contractors/contractor-review";
import { adminFromRequest, recordAdminAction } from "@/lib/audit/admin-log";
import { prisma } from "@/lib/prisma";

const bodySchema = z.object({
  status: z.enum(["APPROVED", "REJECTED"]),
  note: z.string().trim().min(1).max(2000),
});

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const operator = await operatorUser();
  if (!operator) return forbidden("Operator role required");

  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  const { id } = await params;
  try {
    const before = await prisma.contractor.findUnique({ where: { id } });
    const actor = adminFromRequest(operator.id, req);
    const decided = await reviewContractor(id, operator.id, parsed.data, (tx, row) =>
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
    return ok({
      contractor: { id: decided.id, status: decided.status, adminNote: decided.adminNote },
    });
  } catch (err) {
    if (err instanceof ContractorReviewError) {
      if (/not found/i.test(err.message)) return fail(err.message, 404);
      // Неразрешённый переход — состояние, а не ошибка запроса.
      return fail(err.message, /Invalid transition/.test(err.message) ? 409 : 400);
    }
    throw err;
  }
}
