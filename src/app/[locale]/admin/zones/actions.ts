"use server";

// Operator actions on the spot reference — ТЗ §6, §16.5.

import { revalidatePath } from "next/cache";
import { auth } from "@/lib/auth";
import { refreshZoneSpot } from "@/lib/exchange/spot-service";
import { adminFromAction, recordAdminActionOrLog } from "@/lib/audit/admin-log";
import { prisma } from "@/lib/prisma";

export type RefreshActionResult =
  | { ok: true; stored: number }
  | { ok: false; error: string };

/** Pull the day-ahead curve for one zone right now, instead of waiting an hour. */
export async function refreshZone(zoneId: string): Promise<RefreshActionResult> {
  const session = await auth();
  if (!session?.user || session.user.role !== "ADMIN") return { ok: false, error: "Not allowed." };

  const before = await prisma.gridZone.findUnique({ where: { id: zoneId } });
  const result = await refreshZoneSpot(zoneId);
  revalidatePath("/[locale]/admin/zones", "page");

  if (result.status === "refreshed") {
    // Закрытый источник и ошибка источника ничего не меняют — их не пишем.
    await recordAdminActionOrLog({
      actor: await adminFromAction(session.user.id),
      action: "zone.spot.refreshed",
      targetType: "GridZone",
      targetId: zoneId,
      before,
      after: await prisma.gridZone.findUnique({ where: { id: zoneId } }),
      details: { stored: result.stored },
    });
    return { ok: true, stored: result.stored };
  }
  if (result.status === "skipped") return { ok: false, error: result.reason };
  return { ok: false, error: result.error };
}
