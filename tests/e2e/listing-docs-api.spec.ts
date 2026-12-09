// O-7 §4, US-01 — документы KYB загружаются файлом, а не ссылкой.
//
// До этого прогона `/v1` принимал только адреса уже где-то выложенных
// документов, то есть подать заявку на листинг без браузера было нельзя.
// Здесь проходится весь путь: черновик → файл → подача, плюс то, что чужую
// заявку не видно и не пополнить, а из поданной файл не вынуть.

import { test, expect, request as playwrightRequest } from "@playwright/test";
import { PrismaClient } from "@prisma/client";
import { mintToken } from "@/lib/api-tokens/token-service";

const prisma = new PrismaClient();

const PREFIX = "e2e_listingdocs_";
const BASE = process.env.BASE_URL ?? "http://localhost:3000";
/** Настоящий PDF из пяти байт заголовка: тип определяется по байтам. */
const PDF = Buffer.from("%PDF-1.4\n% small but real\n", "utf8");

let companyId: string;
let ownerToken: string;
let strangerToken: string;

test.describe.configure({ mode: "serial" });

async function wipe() {
  await prisma.listingApplication.deleteMany({
    where: { company: { regNumber: { startsWith: PREFIX } } },
  });
  await prisma.company.deleteMany({ where: { regNumber: { startsWith: PREFIX } } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

test.beforeAll(async () => {
  await wipe();

  const user = async (name: string) =>
    (await prisma.user.create({ data: { username: `${PREFIX}${name}`, passwordHash: "x" } })).id;
  const ownerId = await user("owner");
  const strangerId = await user("stranger");

  companyId = (
    await prisma.company.create({
      data: {
        legalName: `${PREFIX}company`,
        country: "SK",
        regNumber: `${PREFIX}reg`,
        type: "PRODUCER",
        ownerUserId: ownerId,
      },
    })
  ).id;

  ownerToken = (await mintToken(ownerId, { name: "e2e owner", scopes: ["read"] })).token;
  strangerToken = (await mintToken(strangerId, { name: "e2e stranger", scopes: ["read"] })).token;
});

test.afterAll(async () => {
  await wipe();
  await prisma.$disconnect();
});

const api = () => playwrightRequest.newContext({ baseURL: BASE });
const asOwner = () => ({ Authorization: `Bearer ${ownerToken}` });
const asStranger = () => ({ Authorization: `Bearer ${strangerToken}` });
const file = (name: string, data: Buffer, mimeType = "application/pdf") => ({
  multipart: { file: { name, mimeType, buffer: data } },
});

test("черновик, файл и подача проходят одним токеном", async () => {
  const ctx = await api();

  const draft = await ctx.post(`/api/v1/companies/${companyId}/listing-application`, {
    headers: asOwner(),
  });
  expect(draft.status()).toBe(201);
  const applicationId = (await draft.json()).application.id;

  // Второй вызов возвращает тот же черновик, а не заводит второй.
  const again = await ctx.post(`/api/v1/companies/${companyId}/listing-application`, {
    headers: asOwner(),
  });
  expect((await again.json()).application.id).toBe(applicationId);

  // Без документов заявка не уходит: §4 требует хотя бы один.
  const empty = await ctx.post("/api/v1/listing-applications", {
    headers: asOwner(),
    data: { companyId },
  });
  expect(empty.status()).toBe(400);

  const uploaded = await ctx.post(`/api/v1/listing-applications/${applicationId}/documents`, {
    headers: asOwner(),
    ...file("licence.pdf", PDF),
  });
  expect(uploaded.status()).toBe(201);
  const document = (await uploaded.json()).document;
  expect(document.mime).toBe("application/pdf");
  expect(document.name).toBe("licence.pdf");

  const listed = await ctx.get(`/api/v1/listing-applications/${applicationId}/documents`, {
    headers: asOwner(),
  });
  expect((await listed.json()).documents).toHaveLength(1);

  // Файл скачивается своим же методом и не из `/public`.
  const fetched = await ctx.get(
    `/api/v1/listing-applications/${applicationId}/documents/${document.docId}`,
    { headers: asOwner() },
  );
  expect(fetched.status()).toBe(200);
  expect(fetched.headers()["content-type"]).toBe("application/pdf");

  const submitted = await ctx.post("/api/v1/listing-applications", {
    headers: asOwner(),
    data: { companyId },
  });
  expect(submitted.status()).toBe(201);
  expect((await submitted.json()).application.status).toBe("SUBMITTED");

  // Из поданной заявки файл уже не вынуть: по нему её смотрят.
  const tooLate = await ctx.delete(
    `/api/v1/listing-applications/${applicationId}/documents/${document.docId}`,
    { headers: asOwner() },
  );
  expect(tooLate.status()).toBe(409);

  await ctx.dispose();
});

test("не-PDF и чужая заявка не проходят", async () => {
  const ctx = await api();

  const draft = await ctx.post(`/api/v1/companies/${companyId}/listing-application`, {
    headers: asOwner(),
  });
  const applicationId = (await draft.json()).application.id;

  // Тип берётся из байтов: «application/pdf» в заголовке части не помогает.
  const notPdf = await ctx.post(`/api/v1/listing-applications/${applicationId}/documents`, {
    headers: asOwner(),
    ...file("fake.pdf", Buffer.from("just text, not a document", "utf8")),
  });
  expect(notPdf.status()).toBe(400);

  const stranger = await ctx.post(`/api/v1/listing-applications/${applicationId}/documents`, {
    headers: asStranger(),
    ...file("licence.pdf", PDF),
  });
  expect(stranger.status()).toBe(403);

  const strangerDraft = await ctx.post(
    `/api/v1/companies/${companyId}/listing-application`,
    { headers: asStranger() },
  );
  expect(strangerDraft.status()).toBe(403);

  const nowhere = await ctx.get("/api/v1/listing-applications/nosuchid/documents", {
    headers: asOwner(),
  });
  expect(nowhere.status()).toBe(404);

  const dropped = await ctx.delete(
    `/api/v1/listing-applications/${applicationId}/documents/nosuchdoc`,
    { headers: asOwner() },
  );
  expect(dropped.status()).toBe(404);

  await ctx.dispose();
});

test("файл возвращается из черновика обратно", async () => {
  const ctx = await api();

  const draft = await ctx.post(`/api/v1/companies/${companyId}/listing-application`, {
    headers: asOwner(),
  });
  const applicationId = (await draft.json()).application.id;

  const uploaded = await ctx.post(`/api/v1/listing-applications/${applicationId}/documents`, {
    headers: asOwner(),
    ...file("second.pdf", PDF),
  });
  const docId = (await uploaded.json()).document.docId;

  const removed = await ctx.delete(
    `/api/v1/listing-applications/${applicationId}/documents/${docId}`,
    { headers: asOwner() },
  );
  expect(removed.status()).toBe(200);
  expect((await removed.json()).documents).toEqual([]);

  await ctx.dispose();
});
