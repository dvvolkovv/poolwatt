// PUT /v1/charger-operators/{head}/subpartners/{sub} — ТЗ §52, O-7.
//
// Комиссия, которую головная сеть берёт на станциях франчайзи. Пишет её
// только головная сеть; §54 оставляет версию на каждую смену, и считается она
// против франчайзи — это из его выручки комиссия уходит, и это его история
// должна её объяснять.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, ok, parseBody, staffUser } from "@/lib/exchange/api";
import { SubpartnerError, saveSubpartnerAgreement } from "@/lib/pricing/subpartner-service";

const bodySchema = z.object({
  chargeFeePct: z.number().min(0).max(100),
  active: z.boolean().optional(),
  note: z.string().trim().max(200).nullable().optional(),
});

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; subId: string }> },
) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const { id, subId } = await params;
  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  try {
    const row = await saveSubpartnerAgreement({
      headId: id,
      subId,
      actorId: actor.user.id,
      chargeFeePct: parsed.data.chargeFeePct,
      active: parsed.data.active,
      note: parsed.data.note ?? null,
    });
    return ok({
      agreement: {
        id: row.id,
        headId: row.headId,
        subId: row.subId,
        chargeFeePct: Number(row.chargeFeePct),
        active: row.active,
        activeFrom: row.activeFrom.toISOString(),
        note: row.note,
      },
    });
  } catch (err) {
    if (err instanceof SubpartnerError) {
      return fail(err.message, /somebody else|No such/.test(err.message) ? 404 : 400);
    }
    throw err;
  }
}
