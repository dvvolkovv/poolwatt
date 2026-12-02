// §15 — отозвать свой токен. Действует сразу: проверка идёт по хешу на каждый
// запрос, и переживать её нечему.

import type { NextRequest } from "next/server";
import { fail, ok, sessionUser, unauthorized } from "@/lib/exchange/api";
import { TokenError, revokeToken } from "@/lib/api-tokens/token-service";

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await sessionUser();
  if (!user) return unauthorized();
  const { id } = await params;

  try {
    await revokeToken(user.id, id);
  } catch (err) {
    if (err instanceof TokenError) return fail(err.message, 404);
    throw err;
  }
  return ok({ revoked: id });
}
