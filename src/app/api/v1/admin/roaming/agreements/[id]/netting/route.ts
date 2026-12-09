// POST /v1/admin/roaming/agreements/{id}/netting — ТЗ §8, O-7.
//
// Закрыть период по коридору: до какой даты и каким документом. Ссылка на
// документ обязательна — без неё закрытый период ничем не подтверждён.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, forbidden, ok, operatorUser, parseBody } from "@/lib/exchange/api";
import { netRoamingPeriod } from "@/lib/exchange/roaming-service";

const bodySchema = z.object({
  upTo: z.string().datetime(),
  reference: z.string().trim().min(2).max(200),
});

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const operator = await operatorUser();
  if (!operator) return forbidden("Operator role required");

  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  const { id } = await params;
  try {
    const result = await netRoamingPeriod({
      agreementId: id,
      upTo: new Date(parsed.data.upTo),
      reference: parsed.data.reference,
      actorUserId: operator.id,
    });
    return ok({
      closedSessions: result.closedSessions,
      deliveredKwh: result.deliveredKwh,
      feeKwh: result.feeKwh,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return fail(message.slice(0, 400), /not found|no such/i.test(message) ? 404 : 400);
  }
}
