// PATCH, DELETE /v1/crews/{crewId} — ТЗ §48, O-7.
//
// Города бригады и её роспуск. Бригаду с открытой работой сервис не отдаёт:
// наряд потерялся бы вместе с ней — это 409, а не 400, потому что запрос
// правильный, мешает состояние.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { cabinetError, fail, ok, parseBody, staffUser } from "@/lib/exchange/api";
import { CrewError, removeCrew, setCrewRegions } from "@/lib/work/crew-service";

const patchSchema = z.object({
  regions: z.array(z.string().max(80)).max(50),
});

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ crewId: string }> },
) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const parsed = await parseBody(req, patchSchema);
  if ("response" in parsed) return parsed.response;

  const { crewId } = await params;
  try {
    const crew = await setCrewRegions(crewId, actor.user.id, parsed.data.regions);
    return ok({ crew: { id: crew.id, name: crew.name, regions: crew.regions } });
  } catch (err) {
    return cabinetError(err);
  }
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ crewId: string }> },
) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const { crewId } = await params;
  try {
    await removeCrew(crewId, actor.user.id);
  } catch (err) {
    if (err instanceof CrewError && /open order/i.test(err.message)) {
      return fail(err.message, 409);
    }
    return cabinetError(err);
  }
  return ok({ removed: crewId });
}
