// PATCH /v1/me/receipt-delivery — ТЗ §46 «клиент выбирает способ в
// настройках; по умолчанию только электронный». §15, O-7.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { ok, parseBody, sessionUser, unauthorized } from "@/lib/exchange/api";
import { readAccountSettings, updateReceiptDelivery } from "@/lib/account/settings-service";

const bodySchema = z.object({
  email: z.boolean(),
  push: z.boolean(),
});

export async function PATCH(req: NextRequest) {
  const user = await sessionUser({ scope: "read" });
  if (!user) return unauthorized();

  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  await updateReceiptDelivery(user.id, parsed.data);
  const settings = await readAccountSettings(user.id);
  return ok({
    receiptDelivery: { email: settings?.receiptEmail, push: settings?.receiptPush },
  });
}
