// PUT, DELETE /v1/crews/{crewId}/members/{employeeId} — ТЗ §48, O-7.
//
// Состав бригады. `PUT` и заводит, и переводит в старшие: место в бригаде
// одно на человека, поэтому повтор того же запроса — не второй участник, а
// тот же с новой подписью. Старший один: сервис снимает прежнего.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { cabinetError, ok, parseBody, staffUser } from "@/lib/exchange/api";
import { addCrewMember, removeCrewMember } from "@/lib/work/crew-service";

const putSchema = z.object({ lead: z.boolean().default(false) });

type Params = { params: Promise<{ crewId: string; employeeId: string }> };

export async function PUT(req: NextRequest, { params }: Params) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const parsed = await parseBody(req, putSchema);
  if ("response" in parsed) return parsed.response;

  const { crewId, employeeId } = await params;
  try {
    await addCrewMember(crewId, employeeId, actor.user.id, { lead: parsed.data.lead });
  } catch (err) {
    return cabinetError(err);
  }
  return ok({ crewId, employeeId, lead: parsed.data.lead });
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const { crewId, employeeId } = await params;
  try {
    await removeCrewMember(crewId, employeeId, actor.user.id);
  } catch (err) {
    return cabinetError(err);
  }
  return ok({ removed: employeeId });
}
