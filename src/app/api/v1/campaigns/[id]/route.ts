// PATCH /v1/campaigns/{id} — ТЗ §42, O-7.
//
// Запустить, поставить на паузу, закончить и пополнить бюджет. Урезать
// бюджет ниже уже обещанного сервис не даёт: эти подарки у водителей на
// руках. Остальные поля черновика редактируются тем же методом — акция,
// которая уже идёт, меняется только бюджетом и состоянием.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { cabinetError, fail, ok, parseBody, staffUser } from "@/lib/exchange/api";
import { setCampaignStatus, updateCampaign } from "@/lib/marketing/campaign-service";

const patchSchema = z.object({
  status: z.enum(["DRAFT", "ACTIVE", "PAUSED", "ENDED"]).optional(),
  budgetKwh: z.number().min(0).max(10_000_000).optional(),
  budgetGrants: z.number().int().positive().max(1_000_000).nullable().optional(),
  name: z.string().trim().min(2).max(120).optional(),
  endsAt: z.string().datetime().nullable().optional(),
});

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const parsed = await parseBody(req, patchSchema);
  if ("response" in parsed) return parsed.response;
  const { status, endsAt, ...rest } = parsed.data;
  const fields = Object.keys(rest).length > 0 || endsAt !== undefined;
  if (!status && !fields) return fail("Nothing to change", 400);

  const { id } = await params;
  try {
    // Поля — первыми, состояние — последним: пополнение бюджета и запуск
    // одним запросом значат «пополни, потом запускай», а не наоборот.
    let campaign = fields
      ? await updateCampaign(id, actor.user.id, {
          ...rest,
          ...(endsAt !== undefined ? { endsAt: endsAt ? new Date(endsAt) : null } : {}),
        })
      : null;
    if (status) campaign = await setCampaignStatus(id, actor.user.id, status);
    if (!campaign) return fail("Nothing to change", 400);
    return ok({
      campaign: {
        id: campaign.id,
        name: campaign.name,
        status: campaign.status,
        budgetKwh: Number(campaign.budgetKwh),
        budgetGrants: campaign.budgetGrants,
        endsAt: campaign.endsAt?.toISOString() ?? null,
      },
    });
  } catch (err) {
    return cabinetError(err);
  }
}
