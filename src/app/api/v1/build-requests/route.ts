// GET, POST /v1/build-requests — ТЗ §50, US-52, O-7.
//
// Заявка хозяина дома: что построить, где, за сколько и когда. До этого
// прогона заводилась только нашей формой — заявка с сайта партнёра или из
// приложения дойти не могла.
//
// Ключ идемпотентности не нужен: заявка не двигает ни деньги, ни
// киловатт-часы, а второй черновик хозяин отменит.

import type { NextRequest } from "next/server";
import { fail, ok, parseBody, sessionUser, unauthorized } from "@/lib/exchange/api";
import { buildRequestSchema } from "@/lib/build-request-schema";
import { RequestError, createRequest } from "@/lib/build/request-service";
import { prisma } from "@/lib/prisma";
import { num } from "@/lib/exchange/decimal";

export async function GET() {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const rows = await prisma.buildRequest.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: "desc" },
    include: {
      _count: { select: { claims: true, producerClaims: true } },
    },
  });

  return ok({
    requests: rows.map((r) => ({
      id: r.id,
      status: r.status,
      source: r.source,
      peakKw: num(r.peakKw),
      wantPowerbank: r.wantPowerbank,
      wantEvCharger: r.wantEvCharger,
      country: r.country,
      city: r.city,
      budget: r.budget,
      timeline: r.timeline,
      claims: r._count.claims + r._count.producerClaims,
      createdAt: r.createdAt.toISOString(),
    })),
  });
}

export async function POST(req: NextRequest) {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const parsed = await parseBody(req, buildRequestSchema);
  if ("response" in parsed) return parsed.response;

  try {
    const created = await createRequest(user.id, parsed.data);
    return ok({ request: { id: created.id, status: created.status } }, 201);
  } catch (err) {
    if (err instanceof RequestError) return fail(err.message, 400);
    throw err;
  }
}
