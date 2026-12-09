// GET, POST /v1/point-templates — ТЗ §31, US-25.
//
// POST creates or updates a template and, when asked, applies it in the same
// call: an owner rolling out a winter tariff across fifty stations wants one
// request, not two. Применить отдельно — `POST /v1/point-templates/{id}/apply`,
// стереть — `DELETE /v1/point-templates/{id}`.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, ok, parseBody, staffUser } from "@/lib/exchange/api";
import {
  TemplateError,
  applyTemplate,
  readTemplates,
  saveTemplate,
} from "@/lib/points/point-template";

const bodySchema = z.object({
  operatorId: z.string().min(1),
  name: z.string().trim().min(2).max(80),
  tariffs: z
    .array(
      z.object({
        label: z.string().max(80).optional().nullable(),
        fromMinute: z.number().int().min(0).max(1440),
        toMinute: z.number().int().min(0).max(1440),
        priceFiat: z.number().min(0).max(1000).optional().nullable(),
        currency: z.string().length(3).optional(),
        priceTokens: z.number().min(0).max(1000).optional().nullable(),
        idleFeePerMin: z.number().min(0).max(1000).optional().nullable(),
        coopDiscount: z.number().int().min(0).max(100).optional().nullable(),
      }),
    )
    .max(12)
    .default([]),
  open24: z.boolean().optional(),
  holidayNote: z.string().max(200).optional().nullable(),
  paymentMethods: z.array(z.string().max(32)).max(10).optional(),
  amenities: z.array(z.string().max(32)).max(20).optional(),
  /** Apply it straight away: null means the whole network. */
  apply: z.boolean().optional(),
  pointIds: z.array(z.string().max(40)).max(500).optional().nullable(),
});

/** Шаблоны одной сети. `operatorId` обязателен: шаблон живёт в сети. */
export async function GET(req: NextRequest) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const operatorId = new URL(req.url).searchParams.get("operatorId");
  if (!operatorId) return fail("operatorId is required", 400);

  try {
    const rows = await readTemplates(operatorId, actor.user.id);
    return ok({
      templates: rows.map((t) => ({
        id: t.id,
        name: t.name,
        tariffs: t.tariffs,
        open24: t.open24,
        holidayNote: t.holidayNote,
        paymentMethods: t.paymentMethods,
        amenities: t.amenities,
        updatedAt: t.updatedAt.toISOString(),
      })),
    });
  } catch (err) {
    if (err instanceof TemplateError) {
      return fail(err.message, /somebody else|No such/.test(err.message) ? 404 : 400);
    }
    throw err;
  }
}

export async function POST(req: NextRequest) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;
  const user = actor.user;

  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;
  const { apply, pointIds, ...input } = parsed.data;

  try {
    const template = await saveTemplate({ ...input, actorId: user.id });
    const applied = apply
      ? (await applyTemplate({ templateId: template.id, pointIds: pointIds ?? null, actorId: user.id }))
          .applied
      : 0;

    return ok(
      { template: { id: template.id, name: template.name, applied } },
      201,
    );
  } catch (err) {
    if (err instanceof TemplateError) {
      return fail(err.message, /somebody else|No such/.test(err.message) ? 404 : 400);
    }
    throw err;
  }
}
