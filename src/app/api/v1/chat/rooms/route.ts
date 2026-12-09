// GET /v1/chat/rooms — мои комнаты и непрочитанное (§48). §50 чата не
// перечисляет: это добавление к списку методов, названное прямо.

import { ok, staffUser } from "@/lib/exchange/api";
import { listMyRooms } from "@/lib/work/chat-service";

export async function GET() {
  // §15 + §47 — право `staff` и включённый второй фактор: см. `staffUser`.
  const actor = await staffUser();
  if ("response" in actor) return actor.response;
  const user = actor.user;
  return ok({ rooms: await listMyRooms(user.id) });
}
