// PATCH /v1/admin/content/{id} — ТЗ §41 «Модерация оператором Poolwatt
// перед публикацией», O-7.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, forbidden, ok, operatorUser, parseBody } from "@/lib/exchange/api";
import { ContentError, decideContent } from "@/lib/marketing/content-service";
import { sendContentDecisionToPartner } from "@/lib/marketing/content-mail";

const bodySchema = z
  .object({
    approved: z.boolean(),
    note: z.string().trim().max(1000).nullable().default(null),
  })
  .refine((v) => v.approved || Boolean(v.note), {
    message: "A refusal requires a note",
    path: ["note"],
  });

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const operator = await operatorUser();
  if (!operator) return forbidden("Operator role required");

  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  const { id } = await params;
  try {
    const content = await decideContent(id, operator.id, parsed.data.approved, parsed.data.note);
    await sendContentDecisionToPartner({
      contentId: content.id,
      approved: parsed.data.approved,
      note: content.reviewNote,
    });
    return ok({
      content: { id: content.id, status: content.status, reviewNote: content.reviewNote },
    });
  } catch (err) {
    if (err instanceof ContentError) {
      return fail(err.message, /no such/i.test(err.message) ? 404 : 409);
    }
    throw err;
  }
}
