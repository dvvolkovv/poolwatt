// PATCH, DELETE /v1/employees/{employeeId} — ТЗ §47, §48, O-7.
//
// Одна запись состава: роль, охват пунктов (§47) и города, по которым §48
// подбирает исполнителя наряда. Три поля — один метод: сеть, которая ведёт
// штат в своей системе, меняет их одним запросом, а не тремя.
//
// Право спрашивают сами сервисы (`requireNetworkOwner`), поэтому здесь нет
// своей проверки — второй ответ на вопрос «кто распоряжается людьми сети»
// разошёлся бы с первым.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { cabinetError, fail, ok, parseBody, staffUser } from "@/lib/exchange/api";
import { prisma } from "@/lib/prisma";
import { removeEmployee, setEmployeeScope } from "@/lib/staff/staff-service";
import { normalizeRegions, setEmployeeRegions } from "@/lib/work/crew-service";

const patchSchema = z.object({
  roleName: z.string().trim().min(2).max(40).optional(),
  /** Пустой список — вся сеть (§47). Не присланный — «не трогай охват». */
  pointIds: z.array(z.string().min(1)).max(500).optional(),
  /** Города §48 списком; нормализацию делает сервис. */
  regions: z.array(z.string().max(80)).max(50).optional(),
});

export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ employeeId: string }> },
) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const parsed = await parseBody(req, patchSchema);
  if ("response" in parsed) return parsed.response;
  const { roleName, pointIds, regions } = parsed.data;
  if (roleName === undefined && pointIds === undefined && regions === undefined) {
    return fail("Nothing to change", 400);
  }

  const { employeeId } = await params;
  try {
    if (roleName !== undefined || pointIds !== undefined) {
      // Охват меняется целиком, поэтому не присланный список — это
      // «оставить как есть», а не «отдать всю сеть».
      const current = await prisma.employee.findUnique({
        where: { id: employeeId },
        select: { pointIds: true },
      });
      await setEmployeeScope(
        employeeId,
        actor.user.id,
        pointIds ?? current?.pointIds ?? [],
        roleName,
      );
    }
    if (regions !== undefined) {
      await setEmployeeRegions(employeeId, actor.user.id, regions);
    }
  } catch (err) {
    return cabinetError(err);
  }

  const employee = await prisma.employee.findUnique({
    where: { id: employeeId },
    include: { role: true, user: { select: { username: true } } },
  });
  if (!employee) return fail("Employee not found", 404);

  return ok({
    employee: {
      id: employee.id,
      username: employee.user.username,
      roleName: employee.role.name,
      permissions: employee.role.permissions,
      pointIds: employee.pointIds,
      regions: normalizeRegions(employee.regions),
    },
  });
}

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ employeeId: string }> },
) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const { employeeId } = await params;
  try {
    await removeEmployee(employeeId, actor.user.id);
  } catch (err) {
    return cabinetError(err);
  }
  return ok({ removed: employeeId });
}
