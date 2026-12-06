// Отмена брони — §33: вовремя плата возвращается, поздно — остаётся сети.
// Правило целиком живёт в службе, метод её только зовёт.

import {
  domainError,
  sessionUser,
  unauthorized,
} from "@/lib/exchange/api";
import { cancelReservation } from "@/lib/reservations/reservation-service";
import { reservationView } from "@/lib/reservations/reservation-view";

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await sessionUser({ scope: "book" });
  if (!user) return unauthorized();

  const { id } = await params;
  try {
    const reservation = await cancelReservation(id, user.id);
    return Response.json({ ok: true, reservation: reservationView(reservation) });
  } catch (err) {
    return domainError(err);
  }
}
