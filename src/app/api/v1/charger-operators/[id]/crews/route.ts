// GET, POST /v1/charger-operators/{id}/crews — ТЗ §48, O-7.
//
// Бригады сети: ими §48 назначает наряд «инженеру или бригаде с учётом
// региона». Читать их может и сотрудник с правом на наряды — диспетчеру
// иначе не видно, кому отдавать работу; заводить — только владелец, потому
// что бригада это люди сети (§47).

import type { NextRequest } from "next/server";
import { z } from "zod";
import { cabinetError, notFound, ok, parseBody, staffUser } from "@/lib/exchange/api";
import { createCrew, readCrews } from "@/lib/work/crew-service";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const { id } = await params;
  const crews = await readCrews(id, actor.user.id);
  // Чужих бригад не существует — тот же ответ, что у страницы.
  return crews ? ok({ crews }) : notFound();
}

const createSchema = z.object({
  name: z.string().trim().min(2).max(80),
  /** Города §48 списком; нормализацию (регистр, повторы) делает сервис. */
  regions: z.array(z.string().max(80)).max(50).default([]),
});

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const parsed = await parseBody(req, createSchema);
  if ("response" in parsed) return parsed.response;

  const { id } = await params;
  try {
    const crew = await createCrew(id, actor.user.id, parsed.data);
    return ok({ crew: { id: crew.id, name: crew.name, regions: crew.regions } }, 201);
  } catch (err) {
    return cabinetError(err);
  }
}
