// POST /v1/admin/zones/{id}/refresh — ТЗ §6, §16.5, O-7.
//
// Подтянуть кривую спота по зоне сейчас, не дожидаясь часа. До этого прогона
// это была кнопка на нашей странице — то есть пересчёт нельзя было ни
// поставить на расписание рядом с биржевым расписанием, ни запустить из
// своей системы наблюдения.
//
// Закрытый источник (`spotFeedOpen`) отвечает 503: это не ошибка звонящего.

import type { NextRequest } from "next/server";
import { fail, forbidden, ok, operatorUser } from "@/lib/exchange/api";
import { refreshZoneSpot } from "@/lib/exchange/spot-service";
import { adminFromRequest, recordAdminActionOrLog } from "@/lib/audit/admin-log";
import { prisma } from "@/lib/prisma";

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const operator = await operatorUser();
  if (!operator) return forbidden("Operator role required");

  const { id } = await params;
  const before = await prisma.gridZone.findUnique({ where: { id } });
  let result;
  try {
    result = await refreshZoneSpot(id);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return fail(message.slice(0, 400), /not found|no .* found/i.test(message) ? 404 : 400);
  }

  if (result.status === "refreshed") {
    // Только удачное обновление: закрытый или упавший источник ничего не меняет.
    await recordAdminActionOrLog({
      actor: adminFromRequest(operator.id, req),
      action: "zone.spot.refreshed",
      targetType: "GridZone",
      targetId: id,
      before,
      after: await prisma.gridZone.findUnique({ where: { id } }),
      details: { stored: result.stored },
    });
    return ok({ stored: result.stored });
  }
  if (result.status === "skipped") return fail(result.reason, 503);
  return fail(result.error, 502);
}
