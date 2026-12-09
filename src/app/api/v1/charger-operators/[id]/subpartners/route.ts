// GET /v1/charger-operators/{id}/subpartners — ТЗ §52, O-7.
//
// Франшиза с двух сторон: чьи сети платят этой и кому платит она сама.

import type { NextRequest } from "next/server";
import { fail, notFound, ok, staffUser } from "@/lib/exchange/api";
import { prisma } from "@/lib/prisma";
import { readSubpartners } from "@/lib/pricing/subpartner-service";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const { id } = await params;
  const operator = await prisma.chargerOperator.findUnique({
    where: { id },
    select: { claimedById: true },
  });
  if (!operator) return notFound();
  if (operator.claimedById !== actor.user.id) return fail("Not your network", 403);

  const rows = await readSubpartners(id);
  const view = (r: (typeof rows)["asHead"][number]) => ({
    id: r.id,
    partnerId: r.partnerId,
    partnerName: r.partnerName,
    chargeFeePct: r.chargeFeePct,
    active: r.active,
    activeFrom: r.activeFrom.toISOString(),
    note: r.note,
  });

  return ok({ asHead: rows.asHead.map(view), asSub: rows.asSub.map(view) });
}
