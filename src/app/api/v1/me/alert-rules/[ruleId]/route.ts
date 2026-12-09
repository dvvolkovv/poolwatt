// PATCH, DELETE /v1/me/alert-rules/{ruleId} — ТЗ §30, O-7.
//
// Выключить порог, не теряя его, или убрать совсем. Чужой порог не
// существует: сервис спрашивает владельца сам.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, ok, parseBody, sessionUser, unauthorized } from "@/lib/exchange/api";
import { AlertRuleError, deleteRule, setRuleActive } from "@/lib/alerts/rule-service";

type Params = { params: Promise<{ ruleId: string }> };

export async function PATCH(req: NextRequest, { params }: Params) {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const parsed = await parseBody(req, z.object({ active: z.boolean() }));
  if ("response" in parsed) return parsed.response;

  const { ruleId } = await params;
  try {
    await setRuleActive(user.id, ruleId, parsed.data.active);
    return ok({ rule: { id: ruleId, active: parsed.data.active } });
  } catch (err) {
    if (err instanceof AlertRuleError) return fail(err.message, 404);
    throw err;
  }
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const { ruleId } = await params;
  try {
    await deleteRule(user.id, ruleId);
  } catch (err) {
    if (err instanceof AlertRuleError) return fail(err.message, 404);
    throw err;
  }
  return ok({ removed: ruleId });
}
