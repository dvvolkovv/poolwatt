// PATCH /v1/admin/build-requests/{id} — ТЗ §50, O-7.
//
// Оператор сводит заявку с исполнителем, закрывает её выполненной или
// отменяет. Записка нужна там, где решение меняет жизнь хозяина дома:
// «свели» и «отменено». Правило в `src/lib/build/request-review.ts`.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, forbidden, ok, operatorUser, parseBody } from "@/lib/exchange/api";
import { BuildReviewError, reviewBuildRequest } from "@/lib/build/request-review";
import { adminFromRequest, recordAdminAction } from "@/lib/audit/admin-log";
import { prisma } from "@/lib/prisma";

const bodySchema = z.object({
  status: z.enum(["MATCHED", "FULFILLED", "CANCELLED"]),
  note: z.string().trim().max(2000).nullable().default(null),
});

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const operator = await operatorUser();
  if (!operator) return forbidden("Operator role required");

  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  const { id } = await params;
  try {
    const before = await prisma.buildRequest.findUnique({ where: { id } });
    const actor = adminFromRequest(operator.id, req);
    const updated = await reviewBuildRequest(id, operator.id, parsed.data, (tx, row) =>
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
    return ok({
      request: { id: updated.id, status: updated.status, adminNote: updated.adminNote },
    });
  } catch (err) {
    if (err instanceof BuildReviewError) {
      if (/not found/i.test(err.message)) return fail(err.message, 404);
      return fail(err.message, /Invalid transition/.test(err.message) ? 409 : 400);
    }
    throw err;
  }
}
