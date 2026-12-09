// GET, PUT, DELETE /v1/build-requests/{id} — ТЗ §50, US-52, O-7.
//
// Одна заявка со своими откликами: кто взялся, с какой запиской и чем
// кончилось. Правка — только пока заявка открыта: исполнитель согласился на
// те условия, что видел. `DELETE` — это отмена, а не стирание: заявка
// остаётся историей, а её ждущие отклики получают ответ.

import type { NextRequest } from "next/server";
import { fail, ok, parseBody, sessionUser, unauthorized } from "@/lib/exchange/api";
import { buildRequestSchema } from "@/lib/build-request-schema";
import { RequestError, cancelRequest, updateRequest } from "@/lib/build/request-service";
import { prisma } from "@/lib/prisma";
import { num } from "@/lib/exchange/decimal";

type Params = { params: Promise<{ id: string }> };

export async function GET(_req: NextRequest, { params }: Params) {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const { id } = await params;
  const request = await prisma.buildRequest.findUnique({
    where: { id },
    include: {
      claims: {
        orderBy: { createdAt: "asc" },
        include: { contractor: { select: { id: true, displayName: true, city: true } } },
      },
      producerClaims: {
        orderBy: { createdAt: "asc" },
        include: { producer: { select: { id: true, displayName: true, handle: true } } },
      },
    },
  });
  // Чужая заявка не существует: что человек хочет построить у себя дома —
  // не публичное объявление.
  if (!request || request.userId !== user.id) return fail("Request not found", 404);

  return ok({
    request: {
      id: request.id,
      status: request.status,
      source: request.source,
      peakKw: num(request.peakKw),
      wantPowerbank: request.wantPowerbank,
      powerbankKwh: request.powerbankKwh == null ? null : num(request.powerbankKwh),
      wantEvCharger: request.wantEvCharger,
      evChargerPorts: request.evChargerPorts,
      evPublicForSale: request.evPublicForSale,
      country: request.country,
      city: request.city,
      addressLine: request.addressLine,
      siteType: request.siteType,
      availableAreaM2: request.availableAreaM2,
      roofOrientation: request.roofOrientation,
      budget: request.budget,
      timeline: request.timeline,
      notes: request.notes,
      createdAt: request.createdAt.toISOString(),
      claims: [
        ...request.claims.map((c) => ({
          id: c.id,
          as: "CONTRACTOR" as const,
          status: c.status,
          message: c.message,
          who: { id: c.contractor.id, name: c.contractor.displayName, city: c.contractor.city },
          createdAt: c.createdAt.toISOString(),
        })),
        ...request.producerClaims.map((c) => ({
          id: c.id,
          as: "PRODUCER" as const,
          status: c.status,
          message: c.message,
          who: { id: c.producer.id, name: c.producer.displayName, handle: c.producer.handle },
          createdAt: c.createdAt.toISOString(),
        })),
      ],
    },
  });
}

export async function PUT(req: NextRequest, { params }: Params) {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const parsed = await parseBody(req, buildRequestSchema);
  if ("response" in parsed) return parsed.response;

  const { id } = await params;
  try {
    const updated = await updateRequest(id, user.id, parsed.data);
    return ok({ request: { id: updated.id, status: updated.status } });
  } catch (err) {
    if (err instanceof RequestError) {
      return fail(err.message, /not found/i.test(err.message) ? 404 : 400);
    }
    throw err;
  }
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const { id } = await params;
  try {
    const cancelled = await cancelRequest(id, user.id);
    return ok({ request: { id: cancelled.id, status: cancelled.status } });
  } catch (err) {
    if (err instanceof RequestError) {
      return fail(err.message, /not found/i.test(err.message) ? 404 : 400);
    }
    throw err;
  }
}
