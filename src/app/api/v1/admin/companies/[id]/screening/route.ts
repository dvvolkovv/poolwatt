// POST /v1/admin/companies/{id}/screening — ТЗ §4, §12, US-02, O-7.
//
// Проверка компании по реестрам и спискам, записанная оператором. Ручная
// проверка без доказательства — это мнение, а не проверка: сервис требует
// сказать, где смотрели и под какой ссылкой.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, forbidden, ok, operatorUser, parseBody } from "@/lib/exchange/api";
import { ScreeningError, recordScreening } from "@/lib/exchange/screening";
import { adminFromRequest, recordAdminAction } from "@/lib/audit/admin-log";
import { prisma } from "@/lib/prisma";

const bodySchema = z.object({
  kind: z.enum(["KYB", "SANCTIONS", "ADVERSE_MEDIA"]),
  result: z.enum(["CLEAR", "HIT", "INCONCLUSIVE"]),
  evidence: z.string().trim().min(1).max(2000),
  /** Поставщика проверки у нас нет; «manual» — честное имя для своей. */
  provider: z.string().trim().max(60).default("manual"),
});

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const operator = await operatorUser();
  if (!operator) return forbidden("Operator role required");

  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  const { id } = await params;
  try {
    const actor = adminFromRequest(operator.id, req);
    // Проверка и строка журнала — одной транзакцией (ред. 7 §2).
    const check = await prisma.$transaction(async (tx) => {
      const row = await recordScreening(
        {
          companyId: id,
          kind: parsed.data.kind,
          result: parsed.data.result,
          provider: parsed.data.provider,
          evidence: parsed.data.evidence,
          checkedById: operator.id,
        },
        tx,
      );
      await recordAdminAction(
        {
          actor,
          action: "screening.recorded",
          targetType: "ScreeningCheck",
          targetId: row.id,
          after: row,
        },
        tx,
      );
      return row;
    });
    return ok({ check: { id: check.id, kind: check.kind, result: check.result } }, 201);
  } catch (err) {
    if (err instanceof ScreeningError) return fail(err.message, 400);
    const message = err instanceof Error ? err.message : String(err);
    return fail(message.slice(0, 400), /not found|no such|foreign key/i.test(message) ? 404 : 400);
  }
}
