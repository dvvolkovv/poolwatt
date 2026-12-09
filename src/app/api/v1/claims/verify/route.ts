// POST /v1/claims/verify — ТЗ §12, §28, O-7.
//
// Код из письма. Удачный ввод отдаёт объект заявителю и тратит код.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, ok, parseBody, sessionUser, unauthorized } from "@/lib/exchange/api";
import { ClaimError, claimByCode } from "@/lib/claim/claim-service";

const bodySchema = z.object({
  entityType: z.enum(["PRODUCER", "CHARGER_OPERATOR"]),
  entityId: z.string().min(1),
  code: z.string().trim().length(6),
});

export async function POST(req: NextRequest) {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  try {
    await claimByCode(user.id, parsed.data);
  } catch (err) {
    if (err instanceof ClaimError) {
      if (/Entity not found/i.test(err.message)) return fail(err.message, 404);
      if (/Already claimed/i.test(err.message)) return fail(err.message, 409);
      // Нет кода, чужой, потраченный, просроченный — 400: по ответу нельзя
      // понять, существовал ли код вообще.
      return fail(err.message, 400);
    }
    throw err;
  }
  return ok({ claimed: true });
}
