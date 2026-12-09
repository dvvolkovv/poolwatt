// POST /v1/pipeline/{leadId}/notes — ТЗ §50, US-51, O-7.
//
// Переписка по площадке: разговор с арендодателем, ответ сетевой компании,
// обещанная дата. Заметки не правятся и не удаляются — переписанное задним
// числом хуже отсутствующего, то же решение, что у чата наряда §48.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, ok, parseBody, staffUser } from "@/lib/exchange/api";
import { LeadError, addLeadNote } from "@/lib/crm/lead-service";

const bodySchema = z.object({ text: z.string().trim().min(1).max(2000) });

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ leadId: string }> },
) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  const { leadId } = await params;
  try {
    const note = await addLeadNote({ leadId, actorId: actor.user.id, text: parsed.data.text });
    return ok(
      { note: { id: note.id, text: note.text, createdAt: note.createdAt.toISOString() } },
      201,
    );
  } catch (err) {
    if (err instanceof LeadError) return fail("Not found", 404);
    throw err;
  }
}
