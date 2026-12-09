// POST /v1/wallets/me/gifts/redeem — ТЗ §42, O-7.
//
// Промокод партнёра, как его вводит водитель: в кабинете, в телефоне или по
// ссылке из QR-наклейки. До этого прогона ввод был только нашей формой.
//
// Ключ идемпотентности не нужен: код действует один раз на человека, и это
// проверяет сама акция (§42 «один раз на клиента»).

import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, ok, parseBody, sessionUser, unauthorized } from "@/lib/exchange/api";
import { redeemPromoCode } from "@/lib/marketing/promo-code";

const bodySchema = z.object({ code: z.string().trim().min(3).max(40) });

export async function POST(req: NextRequest) {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  try {
    const redeemed = await redeemPromoCode(user.id, parsed.data.code);
    return ok(
      { gift: { network: redeemed.networkName, campaign: redeemed.campaignName } },
      201,
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "That code did not work";
    // Чужой, истёкший, уже использованный код — это состояние акции, а не
    // ошибка запроса; выдумывать разные коды ошибок для каждого случая
    // значило бы рассказывать про чужие акции.
    return fail(message.slice(0, 300), 409);
  }
}
