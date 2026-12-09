// Заявка о строительстве — ТЗ §50, US-52.
//
// Хозяин дома просит построить: солнце или ветер, накопитель, зарядка,
// площадка, бюджет, срок. Правила до 2026-12-09 жили внутри серверного
// действия страницы, и метод `/v1` переспросить их было нечем.
//
// Контакты (имя и телефон) — не формальность: без них подрядчику некуда
// звонить, поэтому заявка без них не принимается, а присланные запоминаются
// в профиле, чтобы следующая заполнилась сама.

import { prisma } from "@/lib/prisma";
import { buildRequestSchema, type BuildRequestInput } from "@/lib/build-request-schema";

export class RequestError extends Error {}

function parse(input: BuildRequestInput) {
  const parsed = buildRequestSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue?.path[0];
    throw new RequestError(
      field ? `${String(field)}: ${issue?.message}` : (issue?.message ?? "Invalid request"),
    );
  }
  return parsed.data;
}

type Parsed = ReturnType<typeof parse>;

function requestData(d: Parsed) {
  return {
    source: d.source,
    peakKw: d.peakKw,
    wantPowerbank: d.wantPowerbank,
    powerbankKwh: d.powerbankKwh ?? null,
    wantEvCharger: d.wantEvCharger,
    evChargerPorts: d.evChargerPorts ?? null,
    evPublicForSale: d.evPublicForSale,
    country: d.country,
    city: d.city,
    addressLine: d.addressLine,
    lat: d.lat ?? null,
    lng: d.lng ?? null,
    siteType: d.siteType,
    availableAreaM2: d.availableAreaM2 ?? null,
    roofOrientation: d.roofOrientation ?? null,
    budget: d.budget,
    timeline: d.timeline,
    notes: d.notes ?? null,
  };
}

/** Имя и телефон: из формы, иначе из профиля. Нужны оба. */
async function syncContacts(userId: string, d: Parsed): Promise<void> {
  const existing = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: { name: true, phone: true },
  });
  const name = d.name ?? existing.name;
  const phone = d.phone ?? existing.phone;
  if (!name) throw new RequestError("name: Name is required");
  if (!phone) throw new RequestError("phone: Phone is required");

  if (d.name !== undefined || d.phone !== undefined) {
    await prisma.user.update({
      where: { id: userId },
      data: {
        ...(d.name !== undefined && { name: d.name }),
        ...(d.phone !== undefined && { phone: d.phone }),
      },
    });
  }
}

export async function createRequest(userId: string, input: BuildRequestInput) {
  const d = parse(input);
  await syncContacts(userId, d);

  const created = await prisma.buildRequest.create({
    data: { userId, ...requestData(d) },
  });

  // Оператор узнаёт, что появилось. Письмо никогда не отменяет заявку.
  try {
    const { sendBuildRequestNewToAdmin } = await import("@/lib/resend-build-request");
    await sendBuildRequestNewToAdmin({
      id: created.id,
      source: created.source,
      peakKw: created.peakKw,
      country: created.country,
    });
  } catch (err) {
    console.error("[build-request] admin notification failed:", err);
  }

  return created;
}

async function myOpenRequest(id: string, userId: string) {
  const request = await prisma.buildRequest.findUnique({
    where: { id },
    select: { id: true, userId: true, status: true },
  });
  if (!request || request.userId !== userId) throw new RequestError("Request not found");
  return request;
}

export async function updateRequest(id: string, userId: string, input: BuildRequestInput) {
  const request = await myOpenRequest(id, userId);
  // Правка заявки, по которой уже выбран исполнитель, меняла бы условия
  // задним числом — он согласился на другие.
  if (request.status !== "OPEN") {
    throw new RequestError("Cannot edit a request that is no longer OPEN");
  }

  const d = parse(input);
  await syncContacts(userId, d);
  return prisma.buildRequest.update({ where: { id }, data: requestData(d) });
}

export async function cancelRequest(id: string, userId: string) {
  const request = await myOpenRequest(id, userId);
  if (request.status === "FULFILLED") {
    throw new RequestError("Cannot cancel a fulfilled request");
  }
  // Второй раз — то же состояние, а не ошибка: кнопку нажали дважды.
  if (request.status === "CANCELLED") return request;

  const [cancelled] = await prisma.$transaction([
    prisma.buildRequest.update({
      where: { id },
      data: { status: "CANCELLED", statusChangedAt: new Date(), statusChangedById: userId },
    }),
    // Отклики, которые ждали ответа, его получают: заявки больше нет.
    prisma.buildRequestClaim.updateMany({
      where: { buildRequestId: id, status: "PENDING" },
      data: { status: "WITHDRAWN", respondedAt: new Date() },
    }),
    prisma.producerBuildRequestClaim.updateMany({
      where: { buildRequestId: id, status: "PENDING" },
      data: { status: "WITHDRAWN", respondedAt: new Date() },
    }),
  ]);
  return cancelled;
}
