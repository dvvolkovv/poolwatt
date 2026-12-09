// GET/PATCH /v1/me/profile — настройки аккаунта, ТЗ §15, O-7.
//
// До этого прогона настройки были только страницей: нативный клиент не мог ни
// прочитать, что у человека выбрано, ни поправить имя. Чтение открыто любому
// токену (`read`); запись — праву `account`, потому что профиль это аккаунт.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { cabinetError, notFound, ok, parseBody, sessionUser, unauthorized } from "@/lib/exchange/api";
import { readAccountSettings, updateProfile } from "@/lib/account/settings-service";

export async function GET() {
  const user = await sessionUser({ scope: "read" });
  if (!user) return unauthorized();

  const settings = await readAccountSettings(user.id);
  if (!settings) return notFound("Account not found");
  return ok({ profile: settings });
}

const patchSchema = z
  .object({
    // `null` очищает поле — так же, как пустая строка в форме кабинета.
    name: z.string().max(80).nullable().optional(),
    phone: z.string().max(60).nullable().optional(),
    birthDay: z.number().int().min(1).max(31).nullable().optional(),
    birthMonth: z.number().int().min(1).max(12).nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, { message: "Nothing to change" });

export async function PATCH(req: NextRequest) {
  const user = await sessionUser({ scope: "account" });
  if (!user) return unauthorized();

  const parsed = await parseBody(req, patchSchema);
  if ("response" in parsed) return parsed.response;

  try {
    await updateProfile(user.id, parsed.data);
  } catch (err) {
    return cabinetError(err);
  }
  return ok({ profile: await readAccountSettings(user.id) });
}
