// Бронь разъёма — ТЗ §32–§35, US-30. O-7: до 2026-12-06 забронировать можно
// было только с нашей страницы (серверное действие в `c/[id]/book`), поэтому
// нативный клиент, машина и партнёрская интеграция не могли ничего.
//
// Бронь двигает деньги — плату §33 и гарантию, — поэтому POST требует
// `Idempotency-Key`: повтор возвращает ту же бронь, а не ставит вторую.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import {
  domainError,
  idempotencyKey,
  idempotent,
  parseBody,
  sessionUser,
  unauthorized,
} from "@/lib/exchange/api";
import { createReservation } from "@/lib/reservations/reservation-service";
import { reservationView } from "@/lib/reservations/reservation-view";

const bodySchema = z.object({
  connectorId: z.string().min(1).max(40),
  /** Через сколько минут водитель будет на месте. Окно считает §33. */
  inMinutes: z.number().int().min(0).max(24 * 60),
});

const LIVE = ["CREATED", "ACTIVE"] as const;

export async function POST(req: NextRequest) {
  const user = await sessionUser({ scope: "book" });
  if (!user) return unauthorized();

  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  const key = idempotencyKey(req);
  try {
    return await idempotent({
      endpoint: "POST /v1/reservations",
      key,
      userKey: user.id,
      body: parsed.data,
      run: async () => {
        const reservation = await createReservation({
          userId: user.id,
          connectorId: parsed.data.connectorId,
          eta: new Date(Date.now() + parsed.data.inMinutes * 60_000),
        });
        return { status: 201, data: { reservation: reservationView(reservation) } };
      },
    });
  } catch (err) {
    return domainError(err);
  }
}

/** Свои брони. `status=live` — только те, что ещё впереди (по умолчанию все). */
export async function GET(req: NextRequest) {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const live = new URL(req.url).searchParams.get("status") === "live";
  const rows = await prisma.reservation.findMany({
    where: {
      userId: user.id,
      ...(live ? { status: { in: [...LIVE] }, windowEnd: { gte: new Date() } } : {}),
    },
    orderBy: { windowStart: "desc" },
    take: 100,
  });

  return Response.json({ ok: true, reservations: rows.map(reservationView) });
}
