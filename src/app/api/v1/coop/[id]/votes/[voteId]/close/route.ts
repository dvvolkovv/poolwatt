// POST /v1/coop/{id}/votes/{voteId}/close — ТЗ §21, US-21, O-7.
//
// Итог публикуется закрытием: до него счёта не видит никто, в том числе
// председатель, — иначе последний голосующий читал бы расклад со страницы и
// решал по нему. Второе закрытие отказывает: пересчитать итог задним числом
// значит переписать то, что членам уже показали.

import { cabinetError, ok, sessionUser, unauthorized } from "@/lib/exchange/api";
import { closeMeeting } from "@/lib/exchange/coop-service";

export async function POST(
  _req: Request,
  { params }: { params: Promise<{ id: string; voteId: string }> },
) {
  const user = await sessionUser({ scope: "coop" });
  if (!user) return unauthorized();

  const { id, voteId } = await params;
  try {
    const outcome = await closeMeeting({ coopId: id, userId: user.id, voteId });
    return ok({ result: outcome });
  } catch (err) {
    return cabinetError(err);
  }
}
