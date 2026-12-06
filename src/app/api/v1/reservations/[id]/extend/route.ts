// Продление брони — §32.4, US-31: водитель опаздывает и двигает окно.
// Продление может стоить денег (`extendFeeFiat` §33), поэтому ключ §15
// обязателен: второе нажатие не должно списать плату дважды.

import type { NextRequest } from "next/server";
import {
  domainError,
  idempotencyKey,
  idempotent,
  sessionUser,
  unauthorized,
} from "@/lib/exchange/api";
import { extendReservation } from "@/lib/reservations/reservation-service";
import { reservationView } from "@/lib/reservations/reservation-view";

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await sessionUser({ scope: "book" });
  if (!user) return unauthorized();

  const { id } = await params;
  const key = idempotencyKey(req);
  try {
    return await idempotent({
      endpoint: "POST /v1/reservations/{id}/extend",
      key,
      userKey: user.id,
      body: { id },
      run: async () => {
        const reservation = await extendReservation({ reservationId: id, userId: user.id });
        return { status: 200, data: { reservation: reservationView(reservation) } };
      },
    });
  } catch (err) {
    return domainError(err);
  }
}
