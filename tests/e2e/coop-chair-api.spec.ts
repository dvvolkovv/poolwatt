// O-7 §21 — паи и созыв собрания в API.
//
// До этого прогона голосование в кооперативе нельзя было завести ни со
// страницы, ни методом: `openVote` существовал, но его никто не звал и никто
// не охранял. Здесь проверяется правило, которого раньше не было: созывает и
// правит паи председатель — владелец компании кооператива, и только в своём
// кооперативе.

import { test, expect, request as playwrightRequest } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { mintToken } from "@/lib/api-tokens/token-service";

const prisma = new PrismaClient();

const PREFIX = "e2e_coopchair_";
const ZONE = "E2ECOOPCHAIR";
const BASE = process.env.BASE_URL ?? "http://localhost:3000";

let zoneId: string;
let coopId: string;
let chairToken: string;
let memberToken: string;
let memberId: string;
let memberUserId: string;

test.describe.configure({ mode: "serial" });

async function wipe() {
  await prisma.coopBallot.deleteMany({
    where: { vote: { coop: { name: { startsWith: PREFIX } } } },
  });
  await prisma.coopVote.deleteMany({ where: { coop: { name: { startsWith: PREFIX } } } });
  await prisma.coopMember.deleteMany({ where: { coop: { name: { startsWith: PREFIX } } } });
  await prisma.cooperative.deleteMany({ where: { name: { startsWith: PREFIX } } });
  await prisma.company.deleteMany({ where: { regNumber: { startsWith: PREFIX } } });
  await prisma.wallet.deleteMany({ where: { zone: { code: ZONE } } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
  await prisma.gridZone.deleteMany({ where: { code: ZONE } });
}

test.beforeAll(async () => {
  await wipe();

  zoneId = (
    await prisma.gridZone.create({
      data: { code: ZONE, country: "SK", name: "E2E coop chair zone", currency: "EUR" },
    })
  ).id;

  const user = async (name: string) =>
    (await prisma.user.create({ data: { username: `${PREFIX}${name}`, passwordHash: "x" } })).id;
  const chairUserId = await user("chair");
  memberUserId = await user("member");

  const companyId = (
    await prisma.company.create({
      data: {
        legalName: `${PREFIX}company`,
        country: "SK",
        regNumber: `${PREFIX}reg`,
        type: "COOPERATIVE",
        kybStatus: "APPROVED",
        ownerUserId: chairUserId,
      },
    })
  ).id;

  coopId = (
    await prisma.cooperative.create({ data: { companyId, zoneId, name: `${PREFIX}coop` } })
  ).id;

  memberId = (
    await prisma.coopMember.create({
      data: { coopId, userId: memberUserId, shares: 30, status: "ACTIVE", kycVerifiedAt: new Date() },
    })
  ).id;
  await prisma.coopMember.create({
    data: { coopId, userId: chairUserId, shares: 70, status: "ACTIVE", kycVerifiedAt: new Date() },
  });

  chairToken = (await mintToken(chairUserId, { name: "e2e chair", scopes: ["coop"] })).token;
  memberToken = (await mintToken(memberUserId, { name: "e2e member", scopes: ["coop"] })).token;
});

test.afterAll(async () => {
  await wipe();
  await prisma.$disconnect();
});

const api = () => playwrightRequest.newContext({ baseURL: BASE });
const asChair = () => ({ Authorization: `Bearer ${chairToken}` });
const asMember = () => ({ Authorization: `Bearer ${memberToken}` });

test("реестр паёв отдают председателю и не отдают члену", async () => {
  const ctx = await api();

  const board = await ctx.get(`/api/v1/coop/${coopId}/members`, { headers: asChair() });
  expect(board.status()).toBe(200);
  const body = await board.json();
  expect(body.coop.totalShares).toBe(100);
  expect(body.members).toHaveLength(2);
  expect(body.members[0].sharePercent).toBeCloseTo(70, 3);

  // Член видит свои паи своим методом, а чужие — нет; чужого кооператива для
  // него не существует, поэтому 404, а не 403.
  const refused = await ctx.get(`/api/v1/coop/${coopId}/members`, { headers: asMember() });
  expect(refused.status()).toBe(404);

  const mine = await ctx.get(`/api/v1/coop/${coopId}/shares/me`, { headers: asMember() });
  expect(mine.status()).toBe(200);
  expect((await mine.json()).shares.shares).toBe(30);

  await ctx.dispose();
});

test("председатель правит паи, член — нет", async () => {
  const ctx = await api();

  const saved = await ctx.put(`/api/v1/coop/${coopId}/members/${memberId}/shares`, {
    headers: asChair(),
    data: { shares: 45 },
  });
  expect(saved.status()).toBe(200);
  const body = await saved.json();
  expect(body.member.shares).toBe(45);
  expect(body.totalShares).toBe(115);

  const refused = await ctx.put(`/api/v1/coop/${coopId}/members/${memberId}/shares`, {
    headers: asMember(),
    data: { shares: 1000 },
  });
  expect(refused.status()).toBe(404);
  const member = await prisma.coopMember.findUniqueOrThrow({ where: { id: memberId } });
  expect(member.shares).toBe(45);

  const negative = await ctx.put(`/api/v1/coop/${coopId}/members/${memberId}/shares`, {
    headers: asChair(),
    data: { shares: -1 },
  });
  expect(negative.status()).toBe(422);

  await ctx.dispose();
});

test("собрание созывается, голос подаётся, итог виден только после закрытия", async () => {
  const ctx = await api();
  const closesAt = new Date(Date.now() + 24 * 3600_000).toISOString();

  const refused = await ctx.post(`/api/v1/coop/${coopId}/votes`, {
    headers: asMember(),
    data: { question: "Можно мне созвать?", options: ["Да", "Нет"], closesAt },
  });
  expect(refused.status()).toBe(404);

  const opened = await ctx.post(`/api/v1/coop/${coopId}/votes`, {
    headers: asChair(),
    data: { question: "Купить второй накопитель?", options: ["Да", "Нет"], closesAt },
  });
  expect(opened.status()).toBe(201);
  const voteId = (await opened.json()).vote.id;

  const oneOption = await ctx.post(`/api/v1/coop/${coopId}/votes`, {
    headers: asChair(),
    data: { question: "Только да?", options: ["Да"], closesAt },
  });
  expect(oneOption.status()).toBe(422);

  const inThePast = await ctx.post(`/api/v1/coop/${coopId}/votes`, {
    headers: asChair(),
    data: {
      question: "Задним числом?",
      options: ["Да", "Нет"],
      closesAt: new Date(Date.now() - 1000).toISOString(),
    },
  });
  expect(inThePast.status()).toBe(400);

  const ballot = await ctx.post(`/api/v1/coop/${coopId}/votes/${voteId}/ballot`, {
    headers: asMember(),
    data: { option: "Да" },
  });
  expect(ballot.status()).toBe(200);

  // US-21 — пока голосование открыто, итога нет ни у кого, в том числе у
  // председателя.
  const open = await ctx.get(`/api/v1/coop/${coopId}/votes`, { headers: asChair() });
  const openVote = (await open.json()).votes.find((v: { id: string }) => v.id === voteId);
  expect(openVote.result).toBeNull();

  const memberClose = await ctx.post(`/api/v1/coop/${coopId}/votes/${voteId}/close`, {
    headers: asMember(),
  });
  expect(memberClose.status()).toBe(404);

  const closed = await ctx.post(`/api/v1/coop/${coopId}/votes/${voteId}/close`, {
    headers: asChair(),
  });
  expect(closed.status()).toBe(200);
  expect((await closed.json()).result.winner).toBe("Да");

  const again = await ctx.post(`/api/v1/coop/${coopId}/votes/${voteId}/close`, {
    headers: asChair(),
  });
  expect(again.status()).toBe(400);

  await ctx.dispose();
});
