// PATCH /v1/admin/points/{id} — ТЗ §29.4, US-24, O-7.
//
// Решение оператора по карточке пункта. Отказ без слов бесполезен сети,
// поэтому он требует записки — это проверяет и сам сервис.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, forbidden, ok, operatorUser, parseBody } from "@/lib/exchange/api";
import { PointError, decidePoint } from "@/lib/points/point-service";
import { sendPointDecisionToOwner } from "@/lib/points/point-mail";
import { adminFromRequest, recordAdminAction } from "@/lib/audit/admin-log";
import { prisma } from "@/lib/prisma";

const bodySchema = z
  .object({
    approved: z.boolean(),
    note: z.string().trim().max(1000).nullable().default(null),
  })
  .refine((v) => v.approved || Boolean(v.note), {
    message: "A refusal requires a note",
    path: ["note"],
  });

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const operator = await operatorUser();
  if (!operator) return forbidden("Operator role required");

  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  const { id } = await params;
  try {
    const before = await prisma.acceptancePoint.findUnique({ where: { id } });
    const actor = adminFromRequest(operator.id, req);
    const point = await decidePoint(
      id,
      operator.id,
      parsed.data.approved,
      parsed.data.note,
      (tx, decided) =>
        recordAdminAction(
          {
            actor,
            action: "point.decided",
            targetType: "AcceptancePoint",
            targetId: decided.id,
            before,
            after: decided,
            details: { approved: parsed.data.approved },
          },
          tx,
        ),
    );
    // §4 — сеть узнаёт решение и его причину. Письмо решение не отменяет.
    await sendPointDecisionToOwner({
      pointId: point.id,
      name: point.name,
      approved: parsed.data.approved,
      note: point.reviewNote,
    });
    return ok({
      point: { id: point.id, status: point.status, reviewNote: point.reviewNote },
    });
  } catch (err) {
    if (err instanceof PointError) {
      return fail(err.message, /not found/i.test(err.message) ? 404 : 409);
    }
    throw err;
  }
}
