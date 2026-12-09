// POST /v1/auth/password-reset/confirm — ТЗ §15, O-7.
//
// Смена пароля по ссылке из письма. Ссылка одноразовая и живёт час — как в
// форме.
//
// И гасит все живые токены этого аккаунта. Пароль меняют, когда думают, что
// доступ есть у кого-то ещё; оставить при этом выданные токены значило бы
// оставить ему дверь. Это правило живёт в сервисе, поэтому и форма теперь
// делает то же самое.

import type { NextRequest } from "next/server";
import { fail, ok, parseBody } from "@/lib/exchange/api";
import { resetPasswordSchema } from "@/lib/validation";
import { ResetError, resetPasswordByToken } from "@/lib/password-reset";

export async function POST(req: NextRequest) {
  const parsed = await parseBody(req, resetPasswordSchema);
  if ("response" in parsed) return parsed.response;

  try {
    const result = await resetPasswordByToken(parsed.data.token, parsed.data.newPassword);
    return ok({ changed: true, revokedTokens: result.revokedTokens });
  } catch (err) {
    if (err instanceof ResetError) return fail(err.message, 400);
    throw err;
  }
}
