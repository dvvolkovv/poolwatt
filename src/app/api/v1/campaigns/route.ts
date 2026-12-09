// GET, POST /v1/campaigns — ТЗ §42, §44, O-7.
//
// Конструктор акций и то, что каждая уже отдала, потратила и сожгла (§44).
// До этого прогона акция заводилась только с нашей страницы: сеть со своей
// CRM не могла ни запустить акцию к открытию пункта, ни посмотреть расход.
//
// Бюджет в деньгах закрыт переключателем §19 и отвечает 503 — это не ошибка
// клиента: акция на свою выработку работает целиком и сегодня.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { cabinetError, fail, ok, parseBody, staffUser } from "@/lib/exchange/api";
import {
  createCampaign,
  readCampaigns,
  type CampaignRow,
} from "@/lib/marketing/campaign-service";

const createSchema = z.object({
  operatorId: z.string().min(1),
  name: z.string().trim().min(2).max(120),
  trigger: z.enum([
    "FIRST_CHARGE",
    "NTH_CHARGE",
    "VOLUME_PERIOD",
    "TOKEN_PAYMENT",
    "PROMO_CODE",
    "BIRTHDAY",
  ]),
  triggerN: z.number().int().positive().max(100_000).nullable().default(null),
  triggerPeriodDays: z.number().int().positive().max(365).nullable().default(null),
  /** Ноль — у кэшбэка (US-12): он измеряется процентом, а не киловатт-часами. */
  giftKwh: z.number().min(0).max(100_000),
  cashbackPct: z.number().min(0).max(100).nullable().default(null),
  scopePointIds: z.array(z.string().max(40)).max(200).default([]),
  validityDays: z.number().int().min(1).max(3650),
  oncePerClient: z.boolean().optional(),
  minNextChargeKwh: z.number().positive().max(100_000).nullable().default(null),
  exclusive: z.boolean().optional(),
  discountPct: z.number().min(0).max(100).nullable().optional(),
  freeBooking: z.boolean().optional(),
  promoCode: z.string().trim().max(40).nullable().optional(),
  /** Ноль — у акции, которая обещает только бесплатную бронь. */
  budgetKwh: z.number().min(0).max(10_000_000),
  budgetGrants: z.number().int().positive().max(1_000_000).nullable().optional(),
  fundingSource: z.enum(["TOKENS", "FIAT"]).default("TOKENS"),
  zoneId: z.string().min(1),
  startsAt: z.string().datetime().nullable().default(null),
  endsAt: z.string().datetime().nullable().default(null),
});

export function campaignView(c: CampaignRow) {
  return {
    ...c,
    startsAt: c.startsAt?.toISOString() ?? null,
    endsAt: c.endsAt?.toISOString() ?? null,
  };
}

export async function GET(req: NextRequest) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const operatorId = new URL(req.url).searchParams.get("operatorId");
  if (!operatorId) return fail("operatorId is required", 400);

  try {
    const rows = await readCampaigns(operatorId, actor.user.id);
    return ok({ campaigns: rows.map(campaignView) });
  } catch (err) {
    return cabinetError(err);
  }
}

export async function POST(req: NextRequest) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const parsed = await parseBody(req, createSchema);
  if ("response" in parsed) return parsed.response;
  const { operatorId, startsAt, endsAt, ...input } = parsed.data;

  try {
    const campaign = await createCampaign(operatorId, actor.user.id, {
      ...input,
      startsAt: startsAt ? new Date(startsAt) : null,
      endsAt: endsAt ? new Date(endsAt) : null,
    });
    // Акция рождается черновиком: запускает её отдельный запрос, иначе
    // опечатка в бюджете начала бы раздавать подарки сразу.
    return ok({ campaign: { id: campaign.id, name: campaign.name, status: campaign.status } }, 201);
  } catch (err) {
    return cabinetError(err);
  }
}
