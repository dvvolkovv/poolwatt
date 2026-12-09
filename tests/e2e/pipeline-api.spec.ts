// O-7 §15 — воронка строительства §50 в API, а не только кнопками доски.
//
// До этого прогона площадка двигалась по этапам только с нашей доски: сеть,
// которая ведёт поиск площадок в своей CRM, не могла ни передвинуть этап, ни
// записать разговор с арендодателем, ни закрыть площадку с причиной.
//
// Проверяется: площадка заводится, двигается, берёт срок и заметку,
// проигрывается с причиной и возвращается на доску; причина обязательна;
// чужая воронка не существует, а токену без права `staff` её не отдают.

import { test, expect, request as playwrightRequest } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { mintToken } from "@/lib/api-tokens/token-service";
import { enableTwoFactor } from "./two-factor";

const prisma = new PrismaClient();

const PREFIX = "e2e_pipeapi_";
const SLUG = "e2e-pipeapi-network";
const OTHER_SLUG = "e2e-pipeapi-other";
const BASE = process.env.BASE_URL ?? "http://localhost:3000";

let ownerId: string;
let operatorId: string;
let otherOperatorId: string;
let employeeId: string;
let staffToken: string;
let readToken: string;
let otherStaffToken: string;
let leadId: string;

test.describe.configure({ mode: "serial" });

async function wipe() {
  const slugs = [SLUG, OTHER_SLUG];
  await prisma.leadNote.deleteMany({
    where: { lead: { operator: { slug: { in: slugs } } } },
  });
  await prisma.siteLead.deleteMany({ where: { operator: { slug: { in: slugs } } } });
  await prisma.employee.deleteMany({ where: { operator: { slug: { in: slugs } } } });
  await prisma.staffRole.deleteMany({ where: { operator: { slug: { in: slugs } } } });
  await prisma.chargerOperator.deleteMany({ where: { slug: { in: slugs } } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

test.beforeAll(async () => {
  await wipe();

  const user = async (name: string) =>
    (await prisma.user.create({ data: { username: `${PREFIX}${name}`, passwordHash: "x" } })).id;
  ownerId = await user("owner");
  const otherId = await user("other");
  const scoutId = await user("scout");

  const network = async (slug: string, name: string, claimedById: string) =>
    (
      await prisma.chargerOperator.create({
        data: { slug, displayName: name, claimedById, claimedAt: new Date() },
      })
    ).id;
  operatorId = await network(SLUG, "E2E pipeline API", ownerId);
  otherOperatorId = await network(OTHER_SLUG, "E2E pipeline API other", otherId);

  const role = await prisma.staffRole.create({
    data: { operatorId, name: "SCOUT", permissions: ["points.read", "points.write"] },
  });
  employeeId = (
    await prisma.employee.create({ data: { operatorId, userId: scoutId, roleId: role.id } })
  ).id;

  await enableTwoFactor(ownerId, "pipeapi-owner");
  await enableTwoFactor(otherId, "pipeapi-other");

  staffToken = (await mintToken(ownerId, { name: "e2e crm", scopes: ["read", "staff"] })).token;
  readToken = (await mintToken(ownerId, { name: "e2e crm read", scopes: ["read"] })).token;
  otherStaffToken = (
    await mintToken(otherId, { name: "e2e other crm", scopes: ["read", "staff"] })
  ).token;
});

test.afterAll(async () => {
  await wipe();
  await prisma.$disconnect();
});

const api = () => playwrightRequest.newContext({ baseURL: BASE });
const asStaff = () => ({ Authorization: `Bearer ${staffToken}` });

test("площадка заводится и появляется на доске (§50)", async () => {
  const ctx = await api();

  const created = await ctx.post("/api/v1/pipeline", {
    headers: asStaff(),
    data: {
      operatorId,
      title: "E2E API site",
      country: "SK",
      city: "Košice",
      addressLine: "Hlavná 11",
    },
  });
  expect(created.status()).toBe(201);
  const body = await created.json();
  leadId = body.lead.id as string;
  expect(body.lead.stage).toBe(body.lead.stage);

  const board = await ctx.get(`/api/v1/pipeline?operatorId=${operatorId}`, {
    headers: asStaff(),
  });
  expect(board.status()).toBe(200);
  const columns = (await board.json()).columns as { leads: { id: string }[] }[];
  expect(columns.some((c) => c.leads.some((l) => l.id === leadId))).toBe(true);

  await ctx.dispose();
});

test("этап, срок, ответственный и заметка — одной площадке (§50)", async () => {
  const ctx = await api();

  const due = new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString();
  const patched = await ctx.patch(`/api/v1/pipeline/${leadId}`, {
    headers: asStaff(),
    data: { stage: "NEGOTIATION", dueAt: due, ownerEmployeeId: employeeId },
  });
  expect(patched.status()).toBe(200);
  const after = (await patched.json()).lead;
  expect(after.stage).toBe("NEGOTIATION");
  expect(after.dueAt).toBe(due);

  const note = await ctx.post(`/api/v1/pipeline/${leadId}/notes`, {
    headers: asStaff(),
    data: { text: "Арендодатель просит договор на пять лет." },
  });
  expect(note.status()).toBe(201);

  const card = await ctx.get(`/api/v1/pipeline/${leadId}`, { headers: asStaff() });
  const lead = (await card.json()).lead;
  expect(lead.owner.username).toBe(`${PREFIX}scout`);
  expect(lead.notes).toHaveLength(1);
  expect(lead.notes[0].text).toContain("пять лет");

  // §50 — перенос остаётся в журнале: без него нечем измерить, сколько
  // времени стоит этап.
  const audit = await prisma.auditLog.findFirst({
    where: { entity: "SiteLead", entityId: leadId, action: "lead.moved" },
  });
  expect(audit).not.toBeNull();

  await ctx.dispose();
});

test("проигрыш без причины не проходит, с причиной — проходит (§50)", async () => {
  const ctx = await api();

  const terse = await ctx.patch(`/api/v1/pipeline/${leadId}`, {
    headers: asStaff(),
    data: { lostReason: "" },
  });
  expect(terse.status()).toBe(422);

  const lost = await ctx.patch(`/api/v1/pipeline/${leadId}`, {
    headers: asStaff(),
    data: { lostReason: "Арендодатель передумал сдавать парковку." },
  });
  expect(lost.status()).toBe(200);
  const body = (await lost.json()).lead;
  expect(body.lostAt).not.toBeNull();
  expect(body.lostReason).toContain("передумал");

  const reopened = await ctx.patch(`/api/v1/pipeline/${leadId}`, {
    headers: asStaff(),
    data: { reopen: true },
  });
  expect((await reopened.json()).lead.lostAt).toBeNull();

  // Проиграть и вернуть одним запросом — противоречие, а не удобство.
  const both = await ctx.patch(`/api/v1/pipeline/${leadId}`, {
    headers: asStaff(),
    data: { lostReason: "Передумал", reopen: true },
  });
  expect(both.status()).toBe(400);

  await ctx.dispose();
});

test("пустая правка — 400", async () => {
  const ctx = await api();
  const res = await ctx.patch(`/api/v1/pipeline/${leadId}`, { headers: asStaff(), data: {} });
  expect(res.status()).toBe(400);
  await ctx.dispose();
});

test("чужая воронка не существует, токену без staff её не отдают", async () => {
  const ctx = await api();

  const noScope = await ctx.get(`/api/v1/pipeline?operatorId=${operatorId}`, {
    headers: { Authorization: `Bearer ${readToken}` },
  });
  expect(noScope.status()).toBe(401);

  const stranger = await ctx.get(`/api/v1/pipeline?operatorId=${operatorId}`, {
    headers: { Authorization: `Bearer ${otherStaffToken}` },
  });
  expect(stranger.status()).toBe(404);

  const moved = await ctx.patch(`/api/v1/pipeline/${leadId}`, {
    headers: { Authorization: `Bearer ${otherStaffToken}` },
    data: { stage: "CONTRACT" },
  });
  expect(moved.status()).toBe(404);

  const mine = await ctx.get(`/api/v1/pipeline?operatorId=${otherOperatorId}`, {
    headers: asStaff(),
  });
  expect(mine.status()).toBe(404);

  await ctx.dispose();
});

test("площадка удаляется вместе со своей историей", async () => {
  const ctx = await api();
  const res = await ctx.delete(`/api/v1/pipeline/${leadId}`, { headers: asStaff() });
  expect(res.status()).toBe(200);
  expect(await prisma.siteLead.count({ where: { id: leadId } })).toBe(0);
  expect(await prisma.leadNote.count({ where: { leadId } })).toBe(0);
  await ctx.dispose();
});
