// GET, POST /v1/me/alert-rules — ТЗ §30, O-3, O-7.
//
// Пороги, по которым человек хочет получать уведомления: цена в зоне выше
// или ниже, заряд накопителя выше или ниже, выработка ниже прогноза. Порог
// принадлежит человеку, а не объекту: он подписывается на зону так же, как
// на свой накопитель. До этого прогона порог ставился только с пульта
// объекта в нашем браузере.
//
// Прав токена порог не требует сверх входа: это подписка на собственные
// уведомления, а не действие в сети и не движение денег.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, ok, parseBody, sessionUser, unauthorized } from "@/lib/exchange/api";
import { AlertRuleError, createRule, listRules } from "@/lib/alerts/rule-service";

const bodySchema = z.object({
  kind: z.enum([
    "PRICE_ABOVE",
    "PRICE_BELOW",
    "SOC_ABOVE",
    "SOC_BELOW",
    "GENERATION_BELOW_FORECAST",
  ]),
  /** Цена — про зону, заряд и выработка — про объект; сервис проверит, что есть. */
  zoneId: z.string().min(1).optional(),
  assetId: z.string().min(1).optional(),
  threshold: z.number().finite(),
});

export async function GET() {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const rules = await listRules(user.id);
  return ok({
    rules: rules.map((r) => ({
      id: r.id,
      kind: r.kind,
      zoneId: r.zoneId,
      assetId: r.assetId,
      threshold: Number(r.threshold),
      active: r.active,
      /** Срабатывание — переход, а не состояние: пока держится, это одна новость. */
      firing: r.firing,
      createdAt: r.createdAt.toISOString(),
    })),
  });
}

export async function POST(req: NextRequest) {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  try {
    const rule = await createRule(user.id, parsed.data);
    return ok(
      {
        rule: {
          id: rule.id,
          kind: rule.kind,
          zoneId: rule.zoneId,
          assetId: rule.assetId,
          threshold: Number(rule.threshold),
          active: rule.active,
        },
      },
      201,
    );
  } catch (err) {
    if (err instanceof AlertRuleError) return fail(err.message, 400);
    throw err;
  }
}
