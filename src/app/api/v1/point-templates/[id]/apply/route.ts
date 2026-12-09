// POST /v1/point-templates/{id}/apply — ТЗ §31, US-25, O-7.
//
// Раскатать шаблон: `pointIds: null` — на всю сеть, и это обычный случай
// истории («одно предложение на пятьдесят станций»). Список, в котором назван
// чужой пункт, отказывают целиком, а не сужают молча — владелец, опечатавшийся
// в идентификаторе, должен об этом услышать.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { ok, parseBody, staffUser, cabinetError } from "@/lib/exchange/api";
import { TemplateError, applyTemplate } from "@/lib/points/point-template";

const bodySchema = z.object({
  pointIds: z.array(z.string().max(40)).max(500).nullable().default(null),
});

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const { id } = await params;
  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  try {
    const result = await applyTemplate({
      templateId: id,
      pointIds: parsed.data.pointIds,
      actorId: actor.user.id,
    });
    return ok({ applied: result.applied, pointIds: result.pointIds });
  } catch (err) {
    if (err instanceof TemplateError) return cabinetError(err);
    throw err;
  }
}
