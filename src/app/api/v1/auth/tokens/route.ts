// §15 — свои токены доступа: список и выпуск.
//
// Выпускает только человек своей сессией в браузере: токен, который можно
// выпустить токеном, обходил бы и срок действия, и права.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, ok, parseBody, sessionUser, unauthorized } from "@/lib/exchange/api";
import {
  SCOPES,
  TokenError,
  listTokens,
  mintToken,
  type Scope,
} from "@/lib/api-tokens/token-service";

const schema = z.object({
  name: z.string().trim().min(1).max(60),
  scopes: z.array(z.enum(SCOPES)).min(1),
  expiresInDays: z.number().int().positive().max(3650).nullable().optional(),
});

export async function GET() {
  const user = await sessionUser();
  if (!user) return unauthorized();
  return ok({ tokens: await listTokens(user.id) });
}

export async function POST(req: NextRequest) {
  const user = await sessionUser();
  if (!user) return unauthorized();
  // Токеном новый токен не выпускают.
  if (user.scopes != null) return fail("mint a token from the cabinet, not with a token", 403);

  const parsed = await parseBody(req, schema);
  if ("response" in parsed) return parsed.response;

  try {
    const minted = await mintToken(user.id, {
      name: parsed.data.name,
      scopes: parsed.data.scopes as Scope[],
      expiresInDays: parsed.data.expiresInDays ?? null,
    });
    // Секрет — один раз, здесь и больше нигде.
    return ok({ token: minted }, 201);
  } catch (err) {
    if (err instanceof TokenError) return fail(err.message, 400);
    throw err;
  }
}
