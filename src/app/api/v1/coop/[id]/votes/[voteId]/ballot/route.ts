// POST /v1/coop/{id}/votes/{voteId}/ballot — US-21 «один член — один голос».
//
// O-7: до 2026-12-06 голос существовал только серверным действием
// (`me/coop/actions.ts`), то есть подать его могла лишь наша страница.
// Читать голосования API умел, голосовать — нет.
//
// Ключ идемпотентности не нужен и нарочно: голос — не движение денег, а
// запись «член → вариант», одна на голосование. Повтор переписывает тот же
// бюллетень (уникальный ключ в базе), а не добавляет второй.

import type { NextRequest } from "next/server";
import { z } from "zod";
import {
  domainError,
  forbidden,
  ok,
  parseBody,
  sessionUser,
  unauthorized,
} from "@/lib/exchange/api";
import { castBallot, readMemberShares } from "@/lib/exchange/coop-service";

const bodySchema = z.object({ option: z.string().min(1).max(200) });

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; voteId: string }> },
) {
  const user = await sessionUser({ scope: "coop" });
  if (!user) return unauthorized();

  const { id, voteId } = await params;
  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  // Чужой кооператив не существует для того, кто в нём не состоит: тот же
  // ответ, что у чтения голосований.
  const member = await readMemberShares(id, user.id);
  if (!member) return forbidden("Members only");

  try {
    const ballot = await castBallot({ voteId, userId: user.id, option: parsed.data.option });
    return ok({
      ballot: {
        voteId: ballot.voteId,
        option: ballot.option,
        castAt: ballot.castAt.toISOString(),
      },
    });
  } catch (err) {
    return domainError(err);
  }
}
