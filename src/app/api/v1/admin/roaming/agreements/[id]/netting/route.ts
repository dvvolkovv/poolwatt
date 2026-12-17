// POST /v1/admin/roaming/agreements/{id}/netting — ТЗ §8, O-7.
//
// Закрыть период по коридору: до какой даты и каким документом. Ссылка на
// документ обязательна — без неё закрытый период ничем не подтверждён.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, forbidden, ok, operatorUser, parseBody } from "@/lib/exchange/api";
import { netRoamingPeriod } from "@/lib/exchange/roaming-service";
import { adminFromRequest, recordAdminActionOrLog } from "@/lib/audit/admin-log";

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
  const upTo = new Date(parsed.data.upTo);
  let result;
  try {
    result = await netRoamingPeriod({
      agreementId: id,
      upTo,
      reference: parsed.data.reference,
      actorUserId: operator.id,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return fail(message.slice(0, 400), /not found|no such/i.test(message) ? 404 : 400);
  }
  // Вне try: запись журнала не бросает (ревью 7b, Б3) — её сбой идёт в лог, а
  // ответ остаётся ответом удачного действия, не «коридор не найден».
  await recordAdminActionOrLog({
    actor: adminFromRequest(operator.id, req),
    action: "roaming.netting.run",
    targetType: "RoamingAgreement",
    targetId: id,
    details: {
      upTo: upTo.toISOString(),
      reference: parsed.data.reference,
      closedSessions: result.closedSessions,
      deliveredKwh: result.deliveredKwh,
      feeKwh: result.feeKwh,
    },
  });
  return ok({
    closedSessions: result.closedSessions,
    deliveredKwh: result.deliveredKwh,
    feeKwh: result.feeKwh,
  });
}
