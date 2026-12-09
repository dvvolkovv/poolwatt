// PATCH /v1/build-requests/{id}/claims/{claimId} — ТЗ §50, US-52, O-7.
//
// Два решения об отклике в одном методе, потому что они об одном и том же:
// `ACCEPTED` — хозяин заявки выбрал исполнителя (и этим закрыл заявку и
// отклонил остальные отклики, в обеих таблицах); `WITHDRAWN` — откликнувшийся
// передумал. Кто вправе что, спрашивает сервис.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, ok, parseBody, sessionUser, unauthorized } from "@/lib/exchange/api";
import {
  MatchError,
  acceptContractorClaim,
  acceptProducerClaim,
  withdrawContractorClaim,
  withdrawProducerClaim,
} from "@/lib/build/match-service";

const bodySchema = z
  .object({
    status: z.enum(["ACCEPTED", "WITHDRAWN"]),
    as: z.enum(["CONTRACTOR", "PRODUCER"]),
    /** Снимая отклик, называют, чьим он был: своей организации или объекта. */
    contractorId: z.string().min(1).optional(),
    producerId: z.string().min(1).optional(),
  })
  .superRefine((body, ctx) => {
    if (body.status !== "WITHDRAWN") return;
    if (body.as === "CONTRACTOR" && !body.contractorId) {
      ctx.addIssue({ code: "custom", path: ["contractorId"], message: "contractorId is required" });
    }
    if (body.as === "PRODUCER" && !body.producerId) {
      ctx.addIssue({ code: "custom", path: ["producerId"], message: "producerId is required" });
    }
  });

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string; claimId: string }> },
) {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;
  const body = parsed.data;

  const { claimId } = await params;
  try {
    if (body.status === "ACCEPTED") {
      if (body.as === "CONTRACTOR") await acceptContractorClaim(claimId, user.id);
      else await acceptProducerClaim(claimId, user.id);
    } else if (body.as === "CONTRACTOR") {
      await withdrawContractorClaim({
        claimId,
        contractorId: body.contractorId!,
        userId: user.id,
      });
    } else {
      await withdrawProducerClaim({ claimId, producerId: body.producerId!, userId: user.id });
    }
  } catch (err) {
    if (err instanceof MatchError) {
      if (/concurrently/i.test(err.message)) return fail(err.message, 409);
      return fail(err.message, /not found/i.test(err.message) ? 404 : 400);
    }
    throw err;
  }
  return ok({ claim: { id: claimId, as: body.as, status: body.status } });
}
