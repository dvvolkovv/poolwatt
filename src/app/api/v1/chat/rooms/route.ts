// GET /v1/chat/rooms — мои комнаты и непрочитанное (§48). §50 чата не
// перечисляет: это добавление к списку методов, названное прямо.

import { fail, ok, sessionUser, unauthorized } from "@/lib/exchange/api";
import { staffNeedsEnrolment } from "@/lib/two-factor/staff-gate";
import { listMyRooms } from "@/lib/work/chat-service";

export async function GET() {
  const user = await sessionUser({ scope: "staff" });
  if (!user) return unauthorized();
  // §47 — рабочий метод за вторым фактором: без него страница просит его
  // включить, и метод должен говорить то же самое, а не пускать мимо.
  if (await staffNeedsEnrolment(user.id)) {
    return fail("second factor required (ТЗ §47)", 403);
  }
  return ok({ rooms: await listMyRooms(user.id) });
}
