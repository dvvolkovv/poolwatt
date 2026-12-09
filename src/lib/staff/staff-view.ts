// Состав сети, читающая половина — ТЗ §47 (сотрудники и роли), §48 (города).
//
// До 2026-12-09 этот ответ жил внутри страницы сотрудников: кто в сети, с
// какой ролью, на какие пункты и какие города. Метод `/v1` переспросить его
// было нечем, а копия правила «состав сети отдаёт только владелец»
// разошлась бы с оригиналом в первую же неделю. Поэтому ответ один, и его
// зовут и страница, и метод.

import { prisma } from "@/lib/prisma";
import { ensureBuiltInRoles, type Permission } from "./staff-service";

export interface StaffRow {
  id: string;
  username: string;
  roleName: string;
  permissions: string[];
  /** Пустой список — вся сеть: так §47 и записан. */
  pointIds: string[];
  regions: string[];
  createdAt: string;
}

export interface StaffView {
  operator: { id: string; displayName: string };
  employees: StaffRow[];
  roles: { name: string; permissions: Permission[] }[];
  points: { id: string; name: string }[];
}

/**
 * Состав сети для того, кто им распоряжается.
 *
 * `null` — смотреть нечего: сети нет, либо человек ей никто. Сотрудник с
 * ролью тоже получает `null`: по §47 роли раздаёт владелец, и сотрудник,
 * которому дали `staff.write`, всё равно идёт через владельца — второго
 * ответа на этот вопрос в коде быть не должно. Оператор платформы видит
 * состав: он разбирает жалобы на сеть.
 */
export async function readStaff(
  operatorId: string,
  user: { id: string; role: "USER" | "ADMIN" },
): Promise<StaffView | null> {
  const operator = await prisma.chargerOperator.findUnique({
    where: { id: operatorId },
    select: { id: true, displayName: true, claimedById: true },
  });
  if (!operator) return null;
  if (operator.claimedById !== user.id && user.role !== "ADMIN") return null;

  const roles = await ensureBuiltInRoles(operatorId);
  const [employees, points] = await Promise.all([
    prisma.employee.findMany({
      where: { operatorId },
      orderBy: { createdAt: "asc" },
      include: { role: true, user: { select: { username: true } } },
    }),
    prisma.acceptancePoint.findMany({
      where: { operatorId },
      orderBy: { name: "asc" },
      select: { id: true, name: true },
    }),
  ]);

  return {
    operator: { id: operator.id, displayName: operator.displayName },
    employees: employees.map((e) => ({
      id: e.id,
      username: e.user.username,
      roleName: e.role.name,
      permissions: e.role.permissions,
      pointIds: e.pointIds,
      regions: e.regions,
      createdAt: e.createdAt.toISOString(),
    })),
    roles: roles.map((r) => ({ name: r.name, permissions: r.permissions as Permission[] })),
    points,
  };
}
