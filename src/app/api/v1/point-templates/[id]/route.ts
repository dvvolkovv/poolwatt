// DELETE /v1/point-templates/{id} — ТЗ §31, US-25, O-7.
//
// Пункты оставляют себе то, что шаблон им дал: шаблон — это сокращение при
// заполнении, а не власть, под которой живут тарифы.

import type { NextRequest } from "next/server";
import { fail, ok, staffUser } from "@/lib/exchange/api";
import { TemplateError, deleteTemplate } from "@/lib/points/point-template";

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const { id } = await params;
  try {
    await deleteTemplate(id, actor.user.id);
    return ok({ deleted: true });
  } catch (err) {
    if (err instanceof TemplateError) {
      return fail(err.message, /somebody else|No such/.test(err.message) ? 404 : 400);
    }
    throw err;
  }
}
