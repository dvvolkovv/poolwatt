// PATCH /v1/me/preferences — язык §25, валюта и тема. ТЗ §15, O-7.
//
// Деньгами и аккаунтом это не распоряжается, поэтому хватает права `read`:
// клиент, который показывает цены, должен уметь сохранить выбранную валюту.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { cabinetError, ok, parseBody, sessionUser, unauthorized } from "@/lib/exchange/api";
import {
  ALLOWED_CURRENCIES,
  ALLOWED_THEMES,
  readAccountSettings,
  updatePreferences,
} from "@/lib/account/settings-service";
import { SUPPORTED_LOCALES } from "@/lib/locales";

const bodySchema = z.object({
  locale: z.enum(SUPPORTED_LOCALES).optional(),
  currency: z.enum(ALLOWED_CURRENCIES).optional(),
  theme: z.enum(ALLOWED_THEMES).optional(),
});

export async function PATCH(req: NextRequest) {
  const user = await sessionUser({ scope: "read" });
  if (!user) return unauthorized();

  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  try {
    await updatePreferences(user.id, parsed.data, SUPPORTED_LOCALES);
  } catch (err) {
    return cabinetError(err);
  }
  const settings = await readAccountSettings(user.id);
  return ok({
    preferences: {
      locale: settings?.preferredLocale,
      currency: settings?.preferredCurrency,
      theme: settings?.preferredTheme,
    },
  });
}
