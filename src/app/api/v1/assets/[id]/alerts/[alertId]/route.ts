// PATCH /v1/assets/{id}/alerts/{alertId} — ТЗ §30, US-29, O-7.
//
// Снять аварию с объекта, записав, чем она кончилась. Записка обязательна:
// авария без ответа «что сделали» не история, а шум. До этого прогона
// снималась только кнопкой на пульте.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { domainError, fail, forbidden, notFound, ok, parseBody, sessionUser, unauthorized } from "@/lib/exchange/api";
import { resolveAlert } from "@/lib/exchange/asset-alerts";
import { prisma } from "@/lib/prisma";

const bodySchema = z.object({
  resolved: z.literal(true),
  note: z.string().trim().min(1).max(500),
});

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; alertId: string }> },
) {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  const { id, alertId } = await params;
  const alert = await prisma.assetAlert.findUnique({
    where: { id: alertId },
    select: {
      assetId: true,
      resolvedAt: true,
      asset: { select: { company: { select: { ownerUserId: true } } } },
    },
  });
  if (!alert || alert.assetId !== id) return notFound("Alert not found");
  if (alert.asset.company.ownerUserId !== user.id && user.role !== "ADMIN") return forbidden();
  // Уже снятая авария — состояние, а не ошибка запроса.
  if (alert.resolvedAt) return fail("Alert is already resolved", 409);

  try {
    await resolveAlert(alertId, user.id, parsed.data.note);
  } catch (err) {
    return domainError(err);
  }
  return ok({ resolved: alertId });
}
