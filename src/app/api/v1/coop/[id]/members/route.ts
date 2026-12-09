// GET /v1/coop/{id}/members — реестр паёв, ТЗ §21, O-7.
//
// Это взгляд председателя: кто в кооперативе, сколько у кого паёв и какая
// доля. Член видит только свои паи — `GET /v1/coop/{id}/shares/me`.

import { cabinetError, ok, sessionUser, unauthorized } from "@/lib/exchange/api";
import { readCoopBoard } from "@/lib/exchange/coop-service";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const user = await sessionUser({ scope: "coop" });
  if (!user) return unauthorized();

  const { id } = await params;
  try {
    const board = await readCoopBoard(id, user.id);
    return ok({
      coop: {
        id: board.coopId,
        name: board.coopName,
        companyId: board.companyId,
        companyName: board.companyName,
        currency: board.currency,
        totalShares: board.totalShares,
      },
      members: board.members.map((m) => ({
        ...m,
        kycVerifiedAt: m.kycVerifiedAt?.toISOString() ?? null,
        joinedAt: m.joinedAt.toISOString(),
      })),
    });
  } catch (err) {
    return cabinetError(err);
  }
}
