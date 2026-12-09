// GET, POST /v1/charger-operators/{id}/employees — ТЗ §47, US-47, O-7.
//
// Состав сети: кто в ней, с какой ролью, на какие пункты и какие города §48.
// До 2026-12-09 это было только серверным действием нашей страницы — сеть,
// которая ведёт штат в своей системе, не могла ни провести сотрудника, ни
// снять его. Правило «состав отдаёт владелец» живёт в `readStaff`, его же
// читает страница кабинета.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { cabinetError, notFound, ok, parseBody, staffUser } from "@/lib/exchange/api";
import { readStaff } from "@/lib/staff/staff-view";
import { inviteEmployee } from "@/lib/staff/staff-service";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const { id } = await params;
  const view = await readStaff(id, { id: actor.user.id, role: actor.user.role });
  // Чужая сеть не открывается: её состав для звонящего не существует.
  if (!view) return notFound();

  return ok({
    operator: view.operator,
    employees: view.employees,
    roles: view.roles,
    points: view.points,
  });
}

const inviteSchema = z.object({
  /** Приглашают по нику: человек уже зарегистрирован, иначе приглашать некого. */
  username: z.string().trim().min(2).max(40),
  roleName: z.string().trim().min(2).max(40),
  /** Пустой список — вся сеть, как и на странице. */
  pointIds: z.array(z.string().min(1)).max(500).default([]),
});

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const parsed = await parseBody(req, inviteSchema);
  if ("response" in parsed) return parsed.response;

  const { id } = await params;
  try {
    const employee = await inviteEmployee({
      operatorId: id,
      actorUserId: actor.user.id,
      ...parsed.data,
    });
    return ok(
      {
        employee: {
          id: employee.id,
          roleName: employee.role.name,
          permissions: employee.role.permissions,
          pointIds: employee.pointIds,
          regions: employee.regions,
        },
      },
      201,
    );
  } catch (err) {
    return cabinetError(err);
  }
}
