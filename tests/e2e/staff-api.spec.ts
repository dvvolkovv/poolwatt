// O-7 §15 — штат §47 и бригады §48 в API, а не только серверным действием.
//
// До этого прогона провести сотрудника, поменять ему роль и охват, задать
// города и собрать бригаду могла только наша же страница: сеть, которая
// ведёт штат в своей системе, повторяла всё руками в браузере.
//
// Проверяется то, ради чего методы делались: владелец по токену `staff`
// проводит человека, меняет роль, охват и города, собирает бригаду и
// распускает её; чужая сеть не открывается, сотруднику состав не отдают, а
// бригаду с открытым нарядом не распустить.

import { test, expect, request as playwrightRequest } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { mintToken } from "@/lib/api-tokens/token-service";
import { enableTwoFactor } from "./two-factor";

const prisma = new PrismaClient();

const PREFIX = "e2e_staffapi_";
const SLUG = "e2e-staffapi-network";
const OTHER_SLUG = "e2e-staffapi-other";
const BASE = process.env.BASE_URL ?? "http://localhost:3000";

let ownerId: string;
let hiredId: string;
let operatorId: string;
let otherOperatorId: string;
let pointId: string;
let staffToken: string;
let otherStaffToken: string;
let hiredToken: string;

let employeeId: string;
let secondEmployeeId: string;
let crewId: string;

test.describe.configure({ mode: "serial" });

async function wipe() {
  const slugs = [SLUG, OTHER_SLUG];
  await prisma.workOrder.deleteMany({ where: { point: { operator: { slug: { in: slugs } } } } });
  await prisma.crewMember.deleteMany({
    where: { crew: { operator: { slug: { in: slugs } } } },
  });
  await prisma.crew.deleteMany({ where: { operator: { slug: { in: slugs } } } });
  await prisma.employee.deleteMany({ where: { operator: { slug: { in: slugs } } } });
  await prisma.staffRole.deleteMany({ where: { operator: { slug: { in: slugs } } } });
  await prisma.acceptancePoint.deleteMany({ where: { operator: { slug: { in: slugs } } } });
  await prisma.chargerOperator.deleteMany({ where: { slug: { in: slugs } } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

test.beforeAll(async () => {
  await wipe();

  const user = async (name: string) =>
    (await prisma.user.create({ data: { username: `${PREFIX}${name}`, passwordHash: "x" } })).id;
  ownerId = await user("owner");
  const otherId = await user("other");
  hiredId = await user("hired");
  await user("second");

  const network = async (slug: string, name: string, claimedById: string) =>
    (
      await prisma.chargerOperator.create({
        data: { slug, displayName: name, claimedById, claimedAt: new Date() },
      })
    ).id;
  operatorId = await network(SLUG, "E2E staff API", ownerId);
  otherOperatorId = await network(OTHER_SLUG, "E2E staff API other", otherId);

  pointId = (
    await prisma.acceptancePoint.create({
      data: {
        operatorId,
        type: "CHARGING_STATION",
        name: "E2E staff API point",
        status: "PUBLISHED",
        country: "SK",
        city: "Košice",
        latitude: 48.72,
        longitude: 21.25,
        paymentMethods: ["TOKEN"],
      },
    })
  ).id;

  // §47 — право `staff` не выдаётся без включённого второго фактора.
  await enableTwoFactor(ownerId, "staffapi-owner");
  await enableTwoFactor(otherId, "staffapi-other");
  await enableTwoFactor(hiredId, "staffapi-hired");

  staffToken = (await mintToken(ownerId, { name: "e2e hr", scopes: ["read", "staff"] })).token;
  otherStaffToken = (
    await mintToken(otherId, { name: "e2e other hr", scopes: ["read", "staff"] })
  ).token;
});

test.afterAll(async () => {
  await wipe();
  await prisma.$disconnect();
});

const api = () => playwrightRequest.newContext({ baseURL: BASE });
const asStaff = () => ({ Authorization: `Bearer ${staffToken}` });

test("состав сети читается и человек проводится по токену (§47)", async () => {
  const ctx = await api();

  const empty = await ctx.get(`/api/v1/charger-operators/${operatorId}/employees`, {
    headers: asStaff(),
  });
  expect(empty.status()).toBe(200);
  const before = await empty.json();
  expect(before.employees).toEqual([]);
  // Редактору нужны роли §47 и пункты сети, иначе нечего предложить.
  expect(before.roles.map((r: { name: string }) => r.name)).toContain("ENGINEER");
  expect(before.points).toEqual([{ id: pointId, name: "E2E staff API point" }]);

  const hired = await ctx.post(`/api/v1/charger-operators/${operatorId}/employees`, {
    headers: asStaff(),
    data: { username: `${PREFIX}hired`, roleName: "ENGINEER", pointIds: [pointId] },
  });
  expect(hired.status()).toBe(201);
  employeeId = (await hired.json()).employee.id as string;

  const second = await ctx.post(`/api/v1/charger-operators/${operatorId}/employees`, {
    headers: asStaff(),
    data: { username: `${PREFIX}second`, roleName: "ENGINEER", pointIds: [] },
  });
  expect(second.status()).toBe(201);
  secondEmployeeId = (await second.json()).employee.id as string;

  const again = await ctx.get(`/api/v1/charger-operators/${operatorId}/employees`, {
    headers: asStaff(),
  });
  const list = await again.json();
  const row = list.employees.find((e: { id: string }) => e.id === employeeId);
  expect(row.username).toBe(`${PREFIX}hired`);
  expect(row.pointIds).toEqual([pointId]);
  // §47 — «все действия сотрудников пишутся в журнал аудита», начиная с найма.
  const audit = await prisma.auditLog.findFirst({
    where: { entity: "Employee", entityId: employeeId, action: "staff.invited" },
  });
  expect(audit).not.toBeNull();

  await ctx.dispose();
});

test("повторный найм того же человека — отказ, а не второй сотрудник", async () => {
  const ctx = await api();
  const res = await ctx.post(`/api/v1/charger-operators/${operatorId}/employees`, {
    headers: asStaff(),
    data: { username: `${PREFIX}hired`, roleName: "ENGINEER", pointIds: [] },
  });
  expect(res.status()).toBe(400);
  expect(await prisma.employee.count({ where: { operatorId, userId: hiredId } })).toBe(1);
  await ctx.dispose();
});

test("роль, охват и города меняются одним запросом (§47, §48)", async () => {
  const ctx = await api();

  const res = await ctx.patch(`/api/v1/employees/${employeeId}`, {
    headers: asStaff(),
    data: { roleName: "DISPATCHER", pointIds: [], regions: ["Košice", " košice ", "Prešov"] },
  });
  expect(res.status()).toBe(200);
  const body = await res.json();
  expect(body.employee.roleName).toBe("DISPATCHER");
  // Пустой охват — вся сеть, так §47 и записан.
  expect(body.employee.pointIds).toEqual([]);
  // Город дважды в разном регистре — один город.
  expect(body.employee.regions).toEqual(["Košice", "Prešov"]);

  // Не присланный охват оставляет прежний, а не отдаёт всю сеть.
  const narrowed = await ctx.patch(`/api/v1/employees/${employeeId}`, {
    headers: asStaff(),
    data: { pointIds: [pointId] },
  });
  expect(narrowed.status()).toBe(200);
  const onlyRegions = await ctx.patch(`/api/v1/employees/${employeeId}`, {
    headers: asStaff(),
    data: { regions: ["Košice"] },
  });
  expect((await onlyRegions.json()).employee.pointIds).toEqual([pointId]);

  await ctx.dispose();
});

test("пустой запрос ничего не меняет и говорит об этом", async () => {
  const ctx = await api();
  const res = await ctx.patch(`/api/v1/employees/${employeeId}`, {
    headers: asStaff(),
    data: {},
  });
  expect(res.status()).toBe(400);
  await ctx.dispose();
});

test("чужую сеть и чужого сотрудника по токену не тронуть", async () => {
  const ctx = await api();

  const list = await ctx.get(`/api/v1/charger-operators/${operatorId}/employees`, {
    headers: { Authorization: `Bearer ${otherStaffToken}` },
  });
  expect(list.status()).toBe(404);

  const patched = await ctx.patch(`/api/v1/employees/${employeeId}`, {
    headers: { Authorization: `Bearer ${otherStaffToken}` },
    data: { roleName: "ADMIN" },
  });
  expect(patched.status()).toBe(404);

  const still = await prisma.employee.findUniqueOrThrow({
    where: { id: employeeId },
    include: { role: true },
  });
  expect(still.role.name).toBe("DISPATCHER");

  await ctx.dispose();
});

test("сотруднику состав сети не отдают: роли раздаёт владелец (§47)", async () => {
  hiredToken = (await mintToken(hiredId, { name: "e2e hired", scopes: ["read", "staff"] })).token;
  const ctx = await api();
  const res = await ctx.get(`/api/v1/charger-operators/${operatorId}/employees`, {
    headers: { Authorization: `Bearer ${hiredToken}` },
  });
  expect(res.status()).toBe(404);
  await ctx.dispose();
});

test("бригада §48 собирается, получает город и старшего", async () => {
  const ctx = await api();

  const created = await ctx.post(`/api/v1/charger-operators/${operatorId}/crews`, {
    headers: asStaff(),
    data: { name: "E2E API crew", regions: ["Košice"] },
  });
  expect(created.status()).toBe(201);
  crewId = (await created.json()).crew.id as string;

  const dupe = await ctx.post(`/api/v1/charger-operators/${operatorId}/crews`, {
    headers: asStaff(),
    data: { name: "E2E API crew", regions: [] },
  });
  expect(dupe.status()).toBe(400);

  const lead = await ctx.put(`/api/v1/crews/${crewId}/members/${employeeId}`, {
    headers: asStaff(),
    data: { lead: true },
  });
  expect(lead.status()).toBe(200);
  const member = await ctx.put(`/api/v1/crews/${crewId}/members/${secondEmployeeId}`, {
    headers: asStaff(),
    data: {},
  });
  expect(member.status()).toBe(200);

  const regions = await ctx.patch(`/api/v1/crews/${crewId}`, {
    headers: asStaff(),
    data: { regions: ["Košice", "Prešov"] },
  });
  expect((await regions.json()).crew.regions).toEqual(["Košice", "Prešov"]);

  const list = await ctx.get(`/api/v1/charger-operators/${operatorId}/crews`, {
    headers: asStaff(),
  });
  const crew = (await list.json()).crews.find((c: { id: string }) => c.id === crewId);
  expect(crew.members).toHaveLength(2);
  // Старший один, и он первым в списке.
  expect(crew.members[0]).toMatchObject({ employeeId, lead: true });

  const dropped = await ctx.delete(`/api/v1/crews/${crewId}/members/${secondEmployeeId}`, {
    headers: asStaff(),
  });
  expect(dropped.status()).toBe(200);
  expect(await prisma.crewMember.count({ where: { crewId } })).toBe(1);

  await ctx.dispose();
});

test("бригаду с открытым нарядом не распустить — 409", async () => {
  const order = await prisma.workOrder.create({
    data: {
      operatorId,
      pointId,
      crewId,
      type: "REPAIR",
      status: "ASSIGNED",
      title: "E2E staff API order",
      description: "Открытый наряд: бригаду с ним не распустить.",
    },
  });

  const ctx = await api();
  const refused = await ctx.delete(`/api/v1/crews/${crewId}`, { headers: asStaff() });
  expect(refused.status()).toBe(409);
  expect(await prisma.crew.count({ where: { id: crewId } })).toBe(1);

  await prisma.workOrder.delete({ where: { id: order.id } });
  const removed = await ctx.delete(`/api/v1/crews/${crewId}`, { headers: asStaff() });
  expect(removed.status()).toBe(200);
  expect(await prisma.crew.count({ where: { id: crewId } })).toBe(0);

  await ctx.dispose();
});

test("увольнение по токену снимает сотрудника и пишется в журнал (§47)", async () => {
  const ctx = await api();
  const res = await ctx.delete(`/api/v1/employees/${employeeId}`, { headers: asStaff() });
  expect(res.status()).toBe(200);
  expect(await prisma.employee.count({ where: { id: employeeId } })).toBe(0);
  const audit = await prisma.auditLog.findFirst({
    where: { entity: "Employee", entityId: employeeId, action: "staff.removed" },
  });
  expect(audit).not.toBeNull();
  await ctx.dispose();
});

test("бригады и состав чужой сети не существуют", async () => {
  const ctx = await api();
  const res = await ctx.get(`/api/v1/charger-operators/${otherOperatorId}/crews`, {
    headers: asStaff(),
  });
  expect(res.status()).toBe(404);
  await ctx.dispose();
});
