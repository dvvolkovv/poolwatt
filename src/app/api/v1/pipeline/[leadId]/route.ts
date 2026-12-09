// GET, PATCH, DELETE /v1/pipeline/{leadId} — ТЗ §50, US-51, O-7.
//
// Одна площадка воронки строительства: карточка, перенос по этапам, срок и
// ответственный, проигрыш с причиной и возвращение на доску. До этого
// прогона всё это были кнопки нашей доски — сеть, которая ведёт поиск
// площадок в своей CRM, не могла ни передвинуть этап, ни закрыть площадку.
//
// Один метод на всё состояние площадки: переносить этап и менять срок двумя
// запросами значило бы, что половина правки может не дойти.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, ok, parseBody, staffUser } from "@/lib/exchange/api";
import {
  LEAD_STAGES,
  LeadError,
  deleteLead,
  markLeadLost,
  moveLead,
  readLead,
  reopenLead,
  updateLead,
} from "@/lib/crm/lead-service";

const patchSchema = z.object({
  stage: z.enum(LEAD_STAGES).optional(),
  position: z.number().int().min(0).max(1000).optional(),
  title: z.string().trim().min(2).max(160).optional(),
  country: z.string().max(2).nullable().optional(),
  city: z.string().max(80).nullable().optional(),
  addressLine: z.string().max(200).nullable().optional(),
  ownerEmployeeId: z.string().max(40).nullable().optional(),
  dueAt: z.string().datetime().nullable().optional(),
  /** §50 — «проиграна, с причиной»; пустая причина воронку ничему не учит. */
  lostReason: z.string().trim().min(2).max(300).optional(),
  /** Вернуть на доску: арендодатель передумал ещё раз. */
  reopen: z.boolean().optional(),
});

type Params = { params: Promise<{ leadId: string }> };

/** Площадка целиком: заметки и документы — это её история. */
export async function GET(_req: NextRequest, { params }: Params) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const { leadId } = await params;
  try {
    const lead = await readLead(leadId, actor.user.id);
    if (!lead) return fail("Not found", 404);
    return ok({
      lead: {
        id: lead.id,
        title: lead.title,
        stage: lead.stage,
        country: lead.country,
        city: lead.city,
        addressLine: lead.addressLine,
        latitude: lead.latitude == null ? null : Number(lead.latitude),
        longitude: lead.longitude == null ? null : Number(lead.longitude),
        owner: lead.ownerEmployee
          ? {
              employeeId: lead.ownerEmployee.id,
              username: lead.ownerEmployee.user.username,
              name: lead.ownerEmployee.user.name,
            }
          : null,
        dueAt: lead.dueAt?.toISOString() ?? null,
        lostAt: lead.lostAt?.toISOString() ?? null,
        lostReason: lead.lostReason,
        createdAt: lead.createdAt.toISOString(),
        notes: lead.notes.map((n) => ({
          id: n.id,
          text: n.text,
          createdAt: n.createdAt.toISOString(),
        })),
        documents: lead.documents.map((d) => ({
          id: d.id,
          name: d.name,
          contentType: d.contentType,
          sizeBytes: d.sizeBytes,
          uploadedAt: d.uploadedAt.toISOString(),
          url: `/api/v1/pipeline/documents/${d.id}`,
        })),
      },
    });
  } catch (err) {
    if (err instanceof LeadError) return fail("Not found", 404);
    throw err;
  }
}

export async function PATCH(req: NextRequest, { params }: Params) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const parsed = await parseBody(req, patchSchema);
  if ("response" in parsed) return parsed.response;
  const { stage, position, lostReason, reopen, dueAt, ...rest } = parsed.data;
  const fields = Object.keys(rest).length > 0 || dueAt !== undefined;
  if (!stage && !fields && lostReason === undefined && reopen === undefined) {
    return fail("Nothing to change", 400);
  }
  if (lostReason !== undefined && reopen) {
    return fail("A lead is either lost or back on the board, not both", 400);
  }

  const { leadId } = await params;
  const userId = actor.user.id;
  try {
    if (fields) {
      await updateLead({
        leadId,
        actorId: userId,
        ...rest,
        ...(dueAt !== undefined ? { dueAt: dueAt ? new Date(dueAt) : null } : {}),
      });
    }
    if (stage) await moveLead({ leadId, actorId: userId, stage, position });
    // Проигрыш и возвращение — последними: они про саму площадку, а не про
    // её поля, и должны лечь поверх правки, а не под неё.
    if (lostReason !== undefined) {
      await markLeadLost({ leadId, actorId: userId, reason: lostReason });
    }
    if (reopen) await reopenLead(leadId, userId);

    const lead = await readLead(leadId, userId);
    return ok({
      lead: {
        id: leadId,
        stage: lead?.stage,
        dueAt: lead?.dueAt?.toISOString() ?? null,
        lostAt: lead?.lostAt?.toISOString() ?? null,
        lostReason: lead?.lostReason ?? null,
      },
    });
  } catch (err) {
    if (err instanceof LeadError) {
      return fail(err.message, /somebody else|No such|not found/i.test(err.message) ? 404 : 400);
    }
    throw err;
  }
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const { leadId } = await params;
  try {
    await deleteLead(leadId, actor.user.id);
  } catch (err) {
    if (err instanceof LeadError) return fail("Not found", 404);
    throw err;
  }
  return ok({ removed: leadId });
}
