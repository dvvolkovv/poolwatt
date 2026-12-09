// POST /v1/claims — ТЗ §12, §28, O-7.
//
// «Это мой объект». Доказательство одно: письмо на адрес в домене сайта
// объекта, поэтому почта с общего домена не подходит. Код из письма вводится
// в `POST /v1/claims/verify`.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, ok, parseBody, sessionUser, unauthorized } from "@/lib/exchange/api";
import { ClaimError, requestClaim } from "@/lib/claim/claim-service";

const bodySchema = z.object({
  entityType: z.enum(["PRODUCER", "CHARGER_OPERATOR"]),
  entityId: z.string().min(1),
  email: z.string().email().max(254),
  locale: z.string().max(10).default("en"),
});

export async function POST(req: NextRequest) {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  try {
    await requestClaim(user.id, parsed.data);
  } catch (err) {
    if (err instanceof ClaimError) {
      if (/not found/i.test(err.message)) return fail(err.message, 404);
      if (/Already claimed/i.test(err.message)) return fail(err.message, 409);
      return fail(err.message, 400);
    }
    throw err;
  }
  // Код показывать нельзя: он уходит письмом, и в этом весь смысл.
  return ok({ sent: true }, 202);
}
