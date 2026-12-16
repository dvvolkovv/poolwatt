// O-7 §15, US-21 — голос в API, а не только серверным действием.
//
// Читать голосования `/v1` умел и раньше; подать голос мог только наш
// браузерный экран. Проверяется: член голосует токеном с правом `coop`,
// повтор переписывает тот же бюллетень (один член — один голос), токену без
// права `coop` отказано, чужому кооперативу — тоже.

import { test, expect, request as playwrightRequest } from "@playwright/test";

import { mintToken } from "@/lib/api-tokens/token-service";
import { E2E_BASE_URL, NO_PASSWORD_HASH, e2ePrisma } from "./env";

const prisma = e2ePrisma();

const MEMBER = "e2e_ballotapi_member";
const STRANGER = "e2e_ballotapi_stranger";
const COOP = "e2e-ballotapi-coop";
const ZONE = "E2EBALLOT";
const BASE = E2E_BASE_URL;

let coopId: string;
let voteId: string;
let memberUserId: string;
let coopToken: string;
let readToken: string;
let strangerToken: string;

test.describe.configure({ mode: "serial" });

async function wipe() {
  await prisma.coopBallot.deleteMany({ where: { vote: { coop: { name: COOP } } } });
  await prisma.coopVote.deleteMany({ where: { coop: { name: COOP } } });
  await prisma.coopMember.deleteMany({ where: { coop: { name: COOP } } });
  await prisma.cooperative.deleteMany({ where: { name: COOP } });
  await prisma.company.deleteMany({ where: { regNumber: `${COOP}-reg` } });
  await prisma.gridZone.deleteMany({ where: { code: ZONE } });
  await prisma.user.deleteMany({ where: { username: { in: [MEMBER, STRANGER] } } });
}

test.beforeAll(async () => {
  await wipe();

  const member = await prisma.user.create({ data: { username: MEMBER, passwordHash: NO_PASSWORD_HASH } });
  memberUserId = member.id;
  const stranger = await prisma.user.create({ data: { username: STRANGER, passwordHash: NO_PASSWORD_HASH } });

  const zone = await prisma.gridZone.create({
    data: { code: ZONE, country: "SK", name: "E2E ballot zone", currency: "EUR" },
  });
  const company = await prisma.company.create({
    data: {
      legalName: "E2E ballot coop",
      country: "SK",
      regNumber: `${COOP}-reg`,
      type: "COOPERATIVE",
      kybStatus: "APPROVED",
      ownerUserId: member.id,
    },
  });
  const coop = await prisma.cooperative.create({
    data: { name: COOP, zoneId: zone.id, companyId: company.id },
  });
  coopId = coop.id;
  await prisma.coopMember.create({
    data: {
      coopId: coop.id,
      userId: member.id,
      status: "ACTIVE",
      shares: 3,
      kycVerifiedAt: new Date(),
    },
  });

  voteId = (
    await prisma.coopVote.create({
      data: {
        coopId: coop.id,
        question: "Где ставить накопитель?",
        options: ["у школы", "у депо"],
        status: "OPEN",
        opensAt: new Date(Date.now() - 60_000),
        closesAt: new Date(Date.now() + 3_600_000),
      },
    })
  ).id;

  coopToken = (await mintToken(member.id, { name: "e2e coop", scopes: ["read", "coop"] })).token;
  readToken = (await mintToken(member.id, { name: "e2e read", scopes: ["read"] })).token;
  strangerToken = (
    await mintToken(stranger.id, { name: "e2e stranger", scopes: ["read", "coop"] })
  ).token;
});

test.afterAll(async () => {
  await wipe();
  await prisma.$disconnect();
});

test("член голосует токеном, и второй голос переписывает первый", async () => {
  const api = await playwrightRequest.newContext({ baseURL: BASE });

  const first = await api.post(`/api/v1/coop/${coopId}/votes/${voteId}/ballot`, {
    headers: { Authorization: `Bearer ${coopToken}` },
    data: { option: "у школы" },
  });
  expect(first.status()).toBe(200);
  expect((await first.json()).ballot.option).toBe("у школы");

  const second = await api.post(`/api/v1/coop/${coopId}/votes/${voteId}/ballot`, {
    headers: { Authorization: `Bearer ${coopToken}` },
    data: { option: "у депо" },
  });
  expect(second.status()).toBe(200);

  // Один член — один бюллетень, как бы часто он ни передумывал.
  const ballots = await prisma.coopBallot.findMany({ where: { voteId } });
  expect(ballots).toHaveLength(1);
  expect(ballots[0].option).toBe("у депо");

  await api.dispose();
});

test("токену без права «coop» голос не дают", async () => {
  const api = await playwrightRequest.newContext({ baseURL: BASE });
  const res = await api.post(`/api/v1/coop/${coopId}/votes/${voteId}/ballot`, {
    headers: { Authorization: `Bearer ${readToken}` },
    data: { option: "у школы" },
  });
  expect(res.status()).toBe(401);
  await api.dispose();
});

test("не члену кооператива голос не дают", async () => {
  const api = await playwrightRequest.newContext({ baseURL: BASE });
  const res = await api.post(`/api/v1/coop/${coopId}/votes/${voteId}/ballot`, {
    headers: { Authorization: `Bearer ${strangerToken}` },
    data: { option: "у школы" },
  });
  expect(res.status()).toBe(403);
  expect(await prisma.coopBallot.count({ where: { voteId } })).toBe(1);
  await api.dispose();
});

test("несуществующий вариант не принимается", async () => {
  const api = await playwrightRequest.newContext({ baseURL: BASE });
  const res = await api.post(`/api/v1/coop/${coopId}/votes/${voteId}/ballot`, {
    headers: { Authorization: `Bearer ${coopToken}` },
    data: { option: "у реки" },
  });
  expect(res.status()).toBe(400);
  expect(
    (await prisma.coopBallot.findFirstOrThrow({ where: { voteId, member: { userId: memberUserId } } })).option,
  ).toBe("у депо");
  await api.dispose();
});
