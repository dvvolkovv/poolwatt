// GET /v1/coop/{id}/payouts/{payoutId} — одна выплата со строками расклада
// (§21). Видит председатель; член видит свою долю в `/v1/coop/{id}/shares/me`.

import { cabinetError, ok, sessionUser, unauthorized } from "@/lib/exchange/api";
import { readCoopPayout } from "@/lib/exchange/coop-payout-service";

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string; payoutId: string }> },
) {
  const user = await sessionUser({ scope: "coop" });
  if (!user) return unauthorized();

  const { id, payoutId } = await params;
  try {
    return ok({ payout: await readCoopPayout(id, user.id, payoutId) });
  } catch (err) {
    return cabinetError(err);
  }
}
