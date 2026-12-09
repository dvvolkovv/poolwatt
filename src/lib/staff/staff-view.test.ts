// Состав сети так, как его видит кабинет — ТЗ §47, §48.
//
// До 2026-12-09 этот ответ жил внутри страницы сотрудников, и `/v1` не мог
// его переспросить, не скопировав правило «состав сети отдаёт только
// владелец». Проверяется ровно оно и то, что в ответе есть всё, чем
// распоряжается редактор: роли, охват пунктов и города §48.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { prisma } from "@/lib/prisma";
import { readStaff } from "./staff-view";

const PREFIX = "test_staffview_";
const SLUG = `${PREFIX}net`;

let ownerId: string;
let memberId: string;
let strangerId: string;
let adminId: string;
let operatorId: string;
let pointId: string;

async function wipe() {
  await prisma.crewMember.deleteMany({ where: { crew: { operator: { slug: SLUG } } } });
  await prisma.crew.deleteMany({ where: { operator: { slug: SLUG } } });
  await prisma.employee.deleteMany({ where: { operator: { slug: SLUG } } });
  await prisma.staffRole.deleteMany({ where: { operator: { slug: SLUG } } });
  await prisma.acceptancePoint.deleteMany({ where: { operator: { slug: SLUG } } });
  await prisma.chargerOperator.deleteMany({ where: { slug: SLUG } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

beforeAll(async () => {
  await wipe();

  const user = (name: string, role: "USER" | "ADMIN" = "USER") =>
    prisma.user.create({ data: { username: `${PREFIX}${name}`, passwordHash: "x", role } });
  ownerId = (await user("owner")).id;
  memberId = (await user("member")).id;
  strangerId = (await user("stranger")).id;
  adminId = (await user("admin", "ADMIN")).id;

  operatorId = (
    await prisma.chargerOperator.create({
      data: {
        slug: SLUG,
        displayName: "Staff view network",
        claimedById: ownerId,
        claimedAt: new Date(),
      },
    })
  ).id;

  pointId = (
    await prisma.acceptancePoint.create({
      data: {
        operatorId,
        type: "CHARGING_STATION",
        name: "Staff view point",
        status: "PUBLISHED",
        country: "SK",
        city: "Košice",
        latitude: 48.72,
        longitude: 21.25,
        paymentMethods: ["TOKEN"],
      },
    })
  ).id;

  const role = await prisma.staffRole.create({
    data: { operatorId, name: "ENGINEER", permissions: ["points.read", "workorders.write"] },
  });
  await prisma.employee.create({
    data: {
      operatorId,
      userId: memberId,
      roleId: role.id,
      pointIds: [pointId],
      regions: ["Košice"],
    },
  });
});

afterAll(async () => {
  await wipe();
  await prisma.$disconnect();
});

describe("readStaff", () => {
  it("отдаёт владельцу состав целиком: роль, права, охват и города", async () => {
    const view = await readStaff(operatorId, { id: ownerId, role: "USER" });
    expect(view).not.toBeNull();
    expect(view!.operator.displayName).toBe("Staff view network");

    const row = view!.employees.find((e) => e.username === `${PREFIX}member`);
    expect(row).toBeDefined();
    expect(row!.roleName).toBe("ENGINEER");
    expect(row!.permissions).toContain("workorders.write");
    expect(row!.pointIds).toEqual([pointId]);
    expect(row!.regions).toEqual(["Košice"]);
  });

  it("отдаёт роли §47 и пункты сети — редактору без них нечего предложить", async () => {
    const view = await readStaff(operatorId, { id: ownerId, role: "USER" });
    expect(view!.roles.map((r) => r.name)).toContain("DISPATCHER");
    expect(view!.points).toEqual([{ id: pointId, name: "Staff view point" }]);
  });

  it("чужому — null: состав сети не чужое дело", async () => {
    expect(await readStaff(operatorId, { id: strangerId, role: "USER" })).toBeNull();
  });

  it("сотруднику — тоже null: роли раздаёт владелец (§47)", async () => {
    expect(await readStaff(operatorId, { id: memberId, role: "USER" })).toBeNull();
  });

  it("оператору платформы — видно: он разбирает жалобы на сеть", async () => {
    expect(await readStaff(operatorId, { id: adminId, role: "ADMIN" })).not.toBeNull();
  });

  it("несуществующей сети — null, а не падение", async () => {
    expect(await readStaff("nope", { id: ownerId, role: "USER" })).toBeNull();
  });
});
