// GET, PUT /v1/points/{id}/reservation-policy — ТЗ §33, US-32, O-7.
//
// «Настройки владельца станции»: пускать ли бронь вовсе, сколько разъёмов
// оставить тем, кто приехал без брони, плата и гарантия, сколько ждать
// опоздавшего, за сколько можно отменить бесплатно и как далеко вперёд
// бронируют. Всё это читает водительская бронь, и до 2026-12-09 менять это
// могла только наша страница.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, notFound, ok, parseBody, staffUser } from "@/lib/exchange/api";
import { prisma } from "@/lib/prisma";
import {
  ReservationError,
  readPolicy,
  savePolicy,
} from "@/lib/reservations/reservation-service";
import { maySeePoint } from "@/lib/cabinet/network-view";

const bodySchema = z.object({
  enabled: z.boolean().optional(),
  bookableConnectorIds: z.array(z.string().max(40)).max(50).optional(),
  walkUpConnectors: z.number().int().min(0).max(50).optional(),
  feeFiat: z.number().min(0).max(1000).optional(),
  feeTokens: z.number().min(0).max(1000).optional(),
  currency: z.string().length(3).optional(),
  feeCountsTowards: z.boolean().optional(),
  guaranteeFiat: z.number().min(0).max(10000).optional(),
  noShowPenaltyFiat: z.number().min(0).max(10000).optional(),
  waitMinutes: z.number().int().min(1).max(240).optional(),
  freeCancelMinutes: z.number().int().min(0).max(1440).optional(),
  maxAheadHours: z.number().int().min(1).max(720).optional(),
  extendAllowed: z.boolean().optional(),
  extendFeeFiat: z.number().min(0).max(1000).optional(),
  coopFree: z.boolean().optional(),
});

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const { id } = await params;
  const point = await prisma.acceptancePoint.findUnique({
    where: { id },
    select: { id: true, operatorId: true, operator: { select: { claimedById: true } } },
  });
  if (!point) return notFound();
  const user = { id: actor.user.id, role: actor.user.role };
  if (!(await maySeePoint(point.operatorId, point.id, user, point.operator.claimedById))) {
    return notFound();
  }

  return ok({ policy: await readPolicy(id) });
}

export async function PUT(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const { id } = await params;
  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  try {
    // Менять условия может только владелец сети — это проверяет `savePolicy`.
    const policy = await savePolicy(id, actor.user.id, parsed.data);
    return ok({ policy });
  } catch (err) {
    if (err instanceof ReservationError) {
      return fail(err.message, /not found|Not your network/i.test(err.message) ? 404 : 400);
    }
    throw err;
  }
}
