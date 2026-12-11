// POST /v1/coop/{id}/payouts/{payoutId}/settle — доисполнить расклад (§21).
//
// Нужен в двух случаях: расклад посчитали без исполнения, и исполнение дошло
// не до всех. Платятся только неоплаченные строки, поэтому повтор доплачивает
// остаток и никогда не платит дважды — но ключ идемпотентности всё равно
// обязателен (§15: это деньги).

import type { NextRequest } from "next/server";
import {
  cabinetError,
  idempotencyKey,
  idempotent,
  sessionUser,
  unauthorized,
} from "@/lib/exchange/api";
import { settlePayout } from "@/lib/exchange/coop-payout-service";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; payoutId: string }> },
) {
  const user = await sessionUser({ scope: "coop" });
  if (!user) return unauthorized();

  const { id, payoutId } = await params;
  const key = idempotencyKey(req);
  try {
    return await idempotent({
      endpoint: "POST /v1/coop/{id}/payouts/{payoutId}/settle",
      key,
      userKey: user.id,
      body: { coopId: id, payoutId },
      run: async () => {
        const payout = await settlePayout({ coopId: id, userId: user.id, payoutId });
        return { status: 200, data: { payout } };
      },
    });
  } catch (err) {
    return cabinetError(err);
  }
}
