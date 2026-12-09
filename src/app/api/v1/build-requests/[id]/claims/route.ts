// POST /v1/build-requests/{id}/claims — ТЗ §50, US-52, O-7.
//
// «Я возьмусь». Откликаются две стороны: подрядчик своей организацией и
// производитель своим объектом. Таблицы в базе разные, адрес один — для
// того, кто откликается, это одно и то же действие, и `as` говорит, кем.
//
// До этого прогона отклик был кнопкой нашей страницы: подрядчик со своей
// CRM не мог ответить на заявку, не открыв браузер.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, ok, parseBody, sessionUser, unauthorized } from "@/lib/exchange/api";
import {
  MatchError,
  expressContractorInterest,
  expressProducerInterest,
} from "@/lib/build/match-service";

const bodySchema = z.discriminatedUnion("as", [
  z.object({
    as: z.literal("CONTRACTOR"),
    contractorId: z.string().min(1),
    message: z.string().max(2000).nullable().optional(),
  }),
  z.object({
    as: z.literal("PRODUCER"),
    producerId: z.string().min(1),
    message: z.string().max(2000).nullable().optional(),
  }),
]);

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;
  const body = parsed.data;

  const { id } = await params;
  try {
    const claim =
      body.as === "CONTRACTOR"
        ? await expressContractorInterest({
            buildRequestId: id,
            contractorId: body.contractorId,
            userId: user.id,
            message: body.message ?? null,
          })
        : await expressProducerInterest({
            buildRequestId: id,
            producerId: body.producerId,
            userId: user.id,
            message: body.message ?? null,
          });
    return ok({ claim: { id: claim.id, as: body.as, status: claim.status } }, 201);
  } catch (err) {
    if (err instanceof MatchError) {
      if (/already expressed/i.test(err.message)) return fail(err.message, 409);
      return fail(err.message, /not found/i.test(err.message) ? 404 : 400);
    }
    throw err;
  }
}
