// PATCH, DELETE /v1/marketing/content/{contentId} — ТЗ §41, US-40, O-7.
//
// Расписание §41 и снятие материала. Правка возвращает материал в черновик:
// так решено в сервисе — показанное партнёру решение модерации не относится
// к другому тексту и другому расписанию.
//
// Загрузка файлов живёт отдельно (`POST /v1/partners/{id}/content`): она
// multipart, и байты в один метод с расписанием не ставятся.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { cabinetError, fail, ok, parseBody, staffUser } from "@/lib/exchange/api";
import { deleteContent, updateContent } from "@/lib/marketing/content-service";

const patchSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  body: z.string().max(4000).nullable().optional(),
  linkUrl: z.string().url().max(500).nullable().optional(),
  placements: z.array(z.string().max(32)).max(8).optional(),
  audience: z.enum(["ALL", "NEWCOMERS", "REGULARS", "COOP_MEMBERS", "CARD_HOLDERS"]).optional(),
  pointIds: z.array(z.string().max(40)).max(200).optional(),
  zoneId: z.string().max(40).nullable().optional(),
  radiusKm: z.number().int().positive().max(5000).nullable().optional(),
  /** §41 «Расписание»: окно, дни недели и часы. */
  startsAt: z.string().datetime().nullable().optional(),
  endsAt: z.string().datetime().nullable().optional(),
  weekdays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
  hourFrom: z.number().int().min(0).max(23).nullable().optional(),
  hourTo: z.number().int().min(0).max(23).nullable().optional(),
});

type Params = { params: Promise<{ contentId: string }> };

export async function PATCH(req: NextRequest, { params }: Params) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const parsed = await parseBody(req, patchSchema);
  if ("response" in parsed) return parsed.response;
  const { startsAt, endsAt, ...rest } = parsed.data;
  if (Object.keys(rest).length === 0 && startsAt === undefined && endsAt === undefined) {
    return fail("Nothing to change", 400);
  }

  const { contentId } = await params;
  try {
    const content = await updateContent(contentId, actor.user.id, {
      ...rest,
      ...(startsAt !== undefined ? { startsAt: startsAt ? new Date(startsAt) : null } : {}),
      ...(endsAt !== undefined ? { endsAt: endsAt ? new Date(endsAt) : null } : {}),
    });
    return ok({
      content: {
        id: content.id,
        status: content.status,
        startsAt: content.startsAt?.toISOString() ?? null,
        endsAt: content.endsAt?.toISOString() ?? null,
        weekdays: content.weekdays,
        hourFrom: content.hourFrom,
        hourTo: content.hourTo,
      },
    });
  } catch (err) {
    return cabinetError(err);
  }
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const { contentId } = await params;
  try {
    await deleteContent(contentId, actor.user.id);
  } catch (err) {
    return cabinetError(err);
  }
  return ok({ removed: contentId });
}
