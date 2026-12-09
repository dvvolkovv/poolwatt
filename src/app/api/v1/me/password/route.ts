// PUT /v1/me/password — ТЗ §15, O-7.
//
// Два случая одним методом: смена с проверкой текущего пароля и первый пароль
// аккаунта, созданного через Taler ID (текущего у него нет). Что именно
// произошло, решает не клиент, а наличие хеша: просьба «поставь первый» на
// аккаунт с паролем отказывает.
//
// Смена гасит все живые токены §15 — в том числе тот, которым пришёл этот
// запрос. Клиент после успеха входит заново (`POST /v1/auth/login`), и это
// не неудобство, а смысл: пароль меняют, когда думают, что доступ есть у
// кого-то ещё.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { cabinetError, ok, parseBody, sessionUser, unauthorized } from "@/lib/exchange/api";
import { changePassword, setFirstPassword } from "@/lib/account/settings-service";

const bodySchema = z.object({
  currentPassword: z.string().min(1).max(200).optional(),
  newPassword: z.string().min(1).max(200),
});

export async function PUT(req: NextRequest) {
  const user = await sessionUser({ scope: "account" });
  if (!user) return unauthorized();

  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;
  const { currentPassword, newPassword } = parsed.data;

  try {
    if (currentPassword == null) {
      await setFirstPassword(user.id, newPassword);
      return ok({ passwordSet: true, revokedTokens: 0 });
    }
    const { revokedTokens } = await changePassword(user.id, { currentPassword, newPassword });
    return ok({ passwordSet: true, revokedTokens });
  } catch (err) {
    return cabinetError(err);
  }
}
