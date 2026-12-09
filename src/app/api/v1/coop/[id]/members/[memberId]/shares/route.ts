// PUT /v1/coop/{id}/members/{memberId}/shares — ТЗ §21, O-7.
//
// Паи выпускаются, а не выводятся из чего-то: доля члена не меняется от того,
// что пришёл ещё один. Поэтому это запись числа, а не перерасчёт. Прошлое
// значение уходит в журнал §16.11, и закрытые выплаты оно не переписывает —
// их расклад хранится, а не считается заново.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { cabinetError, ok, parseBody, sessionUser, unauthorized } from "@/lib/exchange/api";
import { readCoopBoard, updateMemberShares } from "@/lib/exchange/coop-service";

const bodySchema = z.object({ shares: z.number().int().min(0).max(1_000_000) });

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; memberId: string }> },
) {
  const user = await sessionUser({ scope: "coop" });
  if (!user) return unauthorized();

  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  const { id, memberId } = await params;
  try {
    await updateMemberShares({ coopId: id, userId: user.id, memberId, shares: parsed.data.shares });
    const board = await readCoopBoard(id, user.id);
    const member = board.members.find((m) => m.memberId === memberId);
    return ok({ totalShares: board.totalShares, member });
  } catch (err) {
    return cabinetError(err);
  }
}
