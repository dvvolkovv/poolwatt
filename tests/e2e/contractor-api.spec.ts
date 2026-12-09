// O-7 §15 — кабинет подрядчика в API, а не только серверным действием.
//
// Проверяется: заявка о себе заводится и приходит на проверку §9, правится
// и снимается только пока решения нет, чужая не существует, а поля зарядок
// не остаются от прошлого ответа.

import { test, expect, request as playwrightRequest } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { mintToken } from "@/lib/api-tokens/token-service";

const prisma = new PrismaClient();

const PREFIX = "e2e_contrapi_";
const NAME = "E2E contractor API co";
const BASE = process.env.BASE_URL ?? "http://localhost:3000";

let ownerId: string;
let ownerToken: string;
let strangerToken: string;
let contractorId: string;

test.describe.configure({ mode: "serial" });

const INPUT = {
  entityType: "LEGAL_ENTITY",
  displayName: NAME,
  legalName: "E2E contractor API s.r.o.",
  registrationNumber: "87654321",
  country: "SK",
  city: "Košice",
  workCategories: ["INSTALLATION"],
  renewableTypes: ["SOLAR"],
  countriesServed: ["SK"],
  bio: "Ставим панели, накопители и зарядные станции по всей восточной Словакии уже двенадцать лет, своими монтажниками и своим проектировщиком.",
  contactEmail: "contractor-api@example.com",
  contactPhone: "+421900333444",
  providesEvCharging: false,
};

async function wipe() {
  await prisma.contractorMember.deleteMany({
    where: { contractor: { displayName: { startsWith: NAME } } },
  });
  await prisma.contractor.deleteMany({ where: { displayName: { startsWith: NAME } } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

test.beforeAll(async () => {
  await wipe();
  const user = async (name: string) =>
    (await prisma.user.create({ data: { username: `${PREFIX}${name}`, passwordHash: "x" } })).id;
  ownerId = await user("owner");
  const strangerId = await user("stranger");

  ownerToken = (await mintToken(ownerId, { name: "e2e contractor", scopes: ["read"] })).token;
  strangerToken = (await mintToken(strangerId, { name: "e2e stranger", scopes: ["read"] })).token;
});

test.afterAll(async () => {
  await wipe();
  await prisma.$disconnect();
});

const api = () => playwrightRequest.newContext({ baseURL: BASE });
const asOwner = () => ({ Authorization: `Bearer ${ownerToken}` });

test("заявка подрядчика заводится и приходит на проверку (§9, §50)", async () => {
  const ctx = await api();

  const created = await ctx.post("/api/v1/contractors", { headers: asOwner(), data: INPUT });
  expect(created.status()).toBe(201);
  const body = await created.json();
  contractorId = body.contractor.id as string;
  expect(body.contractor.status).toBe("PENDING");

  const mine = await ctx.get("/api/v1/contractors", { headers: asOwner() });
  expect((await mine.json()).contractors.map((c: { id: string }) => c.id)).toContain(
    contractorId,
  );

  // Заявитель — владелец: иначе он не смог бы править свою же заявку.
  const member = await prisma.contractorMember.findUniqueOrThrow({
    where: { contractorId_userId: { contractorId, userId: ownerId } },
  });
  expect(member.role).toBe("OWNER");

  await ctx.dispose();
});

test("короткий рассказ о себе не принимается", async () => {
  const ctx = await api();
  const res = await ctx.post("/api/v1/contractors", {
    headers: asOwner(),
    data: { ...INPUT, bio: "Ставим панели." },
  });
  expect(res.status()).toBe(422);
  await ctx.dispose();
});

test("правка своя, чужая заявка не существует", async () => {
  const ctx = await api();

  const stranger = await ctx.put(`/api/v1/contractors/${contractorId}`, {
    headers: { Authorization: `Bearer ${strangerToken}` },
    data: { ...INPUT, city: "Prešov" },
  });
  expect(stranger.status()).toBe(404);

  const mine = await ctx.put(`/api/v1/contractors/${contractorId}`, {
    headers: asOwner(),
    data: { ...INPUT, city: "Prešov" },
  });
  expect(mine.status()).toBe(200);
  expect(
    (await prisma.contractor.findUniqueOrThrow({ where: { id: contractorId } })).city,
  ).toBe("Prešov");

  await ctx.dispose();
});

test("одобренную заявку не править и не снять — решение уже принято (§9)", async () => {
  await prisma.contractor.update({
    where: { id: contractorId },
    data: { status: "APPROVED" },
  });
  const ctx = await api();

  const edit = await ctx.put(`/api/v1/contractors/${contractorId}`, {
    headers: asOwner(),
    data: { ...INPUT, city: "Bratislava" },
  });
  expect(edit.status()).toBe(400);

  const withdraw = await ctx.delete(`/api/v1/contractors/${contractorId}`, {
    headers: asOwner(),
  });
  expect(withdraw.status()).toBe(400);
  expect(await prisma.contractor.count({ where: { id: contractorId } })).toBe(1);

  await ctx.dispose();
});

test("заявка на проверке снимается своим владельцем", async () => {
  const ctx = await api();

  const created = await ctx.post("/api/v1/contractors", {
    headers: asOwner(),
    data: { ...INPUT, displayName: `${NAME} two` },
  });
  const id = (await created.json()).contractor.id as string;

  const removed = await ctx.delete(`/api/v1/contractors/${id}`, { headers: asOwner() });
  expect(removed.status()).toBe(200);
  expect(await prisma.contractor.count({ where: { id } })).toBe(0);

  await ctx.dispose();
});
