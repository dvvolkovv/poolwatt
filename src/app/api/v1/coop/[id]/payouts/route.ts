// GET /v1/coop/{id}/payouts — список выплат кооператива (председатель, §21).
//
// POST — закрыть период: посчитать расклад по паям §16.10 и исполнить его.
// Это деньги, поэтому `Idempotency-Key` обязателен (§15), и исполнитель
// указывается полем `rail`: `INTERNAL` — кошелёк Poolwatt, `CONTRACT` —
// смарт-контракт, который отвечает 503, пока цепочка не названа.

import type { NextRequest } from "next/server";
import { z } from "zod";
import {
  cabinetError,
  fail,
  idempotencyKey,
  idempotent,
  ok,
  parseBody,
  sessionUser,
  unauthorized,
} from "@/lib/exchange/api";
import {
  createPayout,
  previewPayout,
  readCoopPayouts,
} from "@/lib/exchange/coop-payout-service";

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await sessionUser({ scope: "coop" });
  if (!user) return unauthorized();

  const { id } = await params;
  // `?preview=<сумма>` — расклад до нажатия: кто сколько получит и хватает ли
  // в кассе. Отдельным адресом он не нужен: это тот же список, просто вперёд.
  const preview = req.nextUrl.searchParams.get("preview");
  try {
    const payouts = await readCoopPayouts(id, user.id);
    if (preview === null) return ok({ payouts });
    const amount = Number(preview);
    if (!Number.isFinite(amount) || amount < 0) {
      return fail("preview must be a positive amount", 400);
    }
    return ok({ payouts, preview: await previewPayout({ coopId: id, userId: user.id, amount }) });
  } catch (err) {
    return cabinetError(err);
  }
}

const bodySchema = z.object({
  periodStart: z.string().datetime(),
  periodEnd: z.string().datetime(),
  amount: z.number().positive().max(100_000_000),
  note: z.string().trim().max(500).optional().nullable(),
  rail: z.enum(["INTERNAL", "CONTRACT"]).optional(),
  /** false — только посчитать; деньги уйдут отдельным вызовом `settle`. */
  settle: z.boolean().optional(),
});

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await sessionUser({ scope: "coop" });
  if (!user) return unauthorized();

  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  const { id } = await params;
  const key = idempotencyKey(req);
  try {
    return await idempotent({
      endpoint: "POST /v1/coop/{id}/payouts",
      key,
      userKey: user.id,
      body: { coopId: id, ...parsed.data },
      run: async () => {
        const payout = await createPayout({
          coopId: id,
          userId: user.id,
          periodStart: new Date(parsed.data.periodStart),
          periodEnd: new Date(parsed.data.periodEnd),
          amount: parsed.data.amount,
          note: parsed.data.note ?? null,
          rail: parsed.data.rail,
          settle: parsed.data.settle,
          idempotencyKey: key,
        });
        return { status: 201, data: { payout } };
      },
    });
  } catch (err) {
    return cabinetError(err);
  }
}
