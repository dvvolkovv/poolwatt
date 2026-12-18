// GET, PUT /v1/admin/roaming/corridors — ТЗ §8, O-7.
//
// Роуминговые коридоры: откуда, куда, с кем и по какой доле. Деньги по ним
// уходят не здесь — оператор записывает условие и, отдельным методом, то,
// каким документом закрыт период.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, forbidden, ok, operatorUser, parseBody } from "@/lib/exchange/api";
import { upsertRoamingAgreement } from "@/lib/exchange/roaming-service";
import { prisma } from "@/lib/prisma";
import { requireZone } from "@/lib/exchange/zone-service";
import { adminFromRequest, recordAdminAction } from "@/lib/audit/admin-log";
import { errorForLog, isDatabaseError } from "@/lib/public-error";

const bodySchema = z.object({
  /** Код зоны, как его видит человек: `SK`, `CZ-W` — сервис найдёт зону. */
  homeZone: z.string().min(1).max(40),
  visitedZone: z.string().min(1).max(40),
  partnerName: z.string().trim().min(2).max(120),
  feePct: z.number().min(0).max(100),
  dailyLimitKwh: z.number().min(0).max(1_000_000).nullable().default(null),
  enabled: z.boolean().default(true),
});

export async function GET() {
  const operator = await operatorUser();
  if (!operator) return forbidden("Operator role required");

  const rows = await prisma.roamingAgreement.findMany({
    orderBy: [{ partnerName: "asc" }, { createdAt: "asc" }],
    include: {
      homeZone: { select: { code: true } },
      visitedZone: { select: { code: true } },
    },
  });

  return ok({
    corridors: rows.map((r) => ({
      id: r.id,
      partnerName: r.partnerName,
      homeZone: r.homeZone.code,
      visitedZone: r.visitedZone.code,
      feePct: Number(r.feePct),
      dailyLimitKwh: r.dailyLimitKwh == null ? null : Number(r.dailyLimitKwh),
      enabled: r.enabled,
    })),
  });
}

export async function PUT(req: NextRequest) {
  const operator = await operatorUser();
  if (!operator) return forbidden("Operator role required");

  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  try {
    // «До» — коридор по той же паре зон, которую найдёт сервис.
    const [home, visited] = await Promise.all([
      requireZone(parsed.data.homeZone),
      requireZone(parsed.data.visitedZone),
    ]);
    const before = await prisma.roamingAgreement.findUnique({
      where: { homeZoneId_visitedZoneId: { homeZoneId: home.id, visitedZoneId: visited.id } },
    });
    const actor = adminFromRequest(operator.id, req);
    // Служба принимает клиент транзакции, поэтому коридор и строка журнала
    // ложатся вместе (ред. 7 §2): коридор решает, по какой цене считается
    // чужая зарядка, и правка без следа недопустима.
    const agreement = await prisma.$transaction(async (tx) => {
      const row = await upsertRoamingAgreement(
        { ...parsed.data, actorUserId: operator.id },
        tx,
      );
      await recordAdminAction(
        {
          actor,
          action: "roaming.corridor.saved",
          targetType: "RoamingAgreement",
          targetId: row.id,
          before,
          after: row,
        },
        tx,
      );
      return row;
    });
    return ok({ corridor: { id: agreement.id, enabled: agreement.enabled } });
  } catch (err) {
    // Текст ошибки базы наружу не идёт — только доменные сообщения (ревью 7b, Б10).
    if (isDatabaseError(err) || !(err instanceof Error)) {
      console.error("[roaming/corridors] не сохранилось", errorForLog(err));
      return fail("could not save the corridor", 500);
    }
    const message = err.message;
    return fail(message.slice(0, 400), /unknown|no such|not found/i.test(message) ? 404 : 400);
  }
}
