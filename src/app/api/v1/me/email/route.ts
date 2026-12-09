// PUT /v1/me/email — ТЗ §15, O-7.
//
// Адрес не присваивается этим запросом: уходит письмо, и адрес становится
// адресом аккаунта, когда человек откроет ссылку. Иначе чужую почту можно
// было бы записать себе и собирать на неё чеки §46.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { cabinetError, ok, parseBody, sessionUser, unauthorized } from "@/lib/exchange/api";
import { requestEmailChange } from "@/lib/account/settings-service";

const bodySchema = z.object({
  email: z.string().min(3).max(200),
  /** Язык письма §25; по умолчанию язык аккаунта. */
  locale: z.string().max(10).optional(),
});

export async function PUT(req: NextRequest) {
  const user = await sessionUser({ scope: "account" });
  if (!user) return unauthorized();

  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  try {
    const { email } = await requestEmailChange(user.id, parsed.data);
    return ok({ verificationSent: true, email }, 202);
  } catch (err) {
    return cabinetError(err);
  }
}
