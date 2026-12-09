// DELETE /v1/me — удалить свой аккаунт, ТЗ §10, §15, O-7.
//
// Подтверждение — свой же ник в теле запроса: у метода нет страницы с
// опасной зоной, и промах кнопкой не должен стоить аккаунта. Выгрузка своих
// данных до удаления — `GET /v1/me/export` (§10, ст. 20).

import type { NextRequest } from "next/server";
import { z } from "zod";
import { cabinetError, ok, parseBody, sessionUser, unauthorized } from "@/lib/exchange/api";
import { deleteOwnAccount } from "@/lib/account/settings-service";

const bodySchema = z.object({ confirm: z.string().min(1).max(60) });

export async function DELETE(req: NextRequest) {
  const user = await sessionUser({ scope: "account" });
  if (!user) return unauthorized();

  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  try {
    await deleteOwnAccount(user.id, parsed.data.confirm);
  } catch (err) {
    return cabinetError(err);
  }
  return ok({ deleted: true });
}
