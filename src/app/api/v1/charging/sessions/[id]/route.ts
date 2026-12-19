// GET /v1/charging/sessions/{id} — состояние сеанса (этап 1 единого ТЗ, экран
// 6). Ничего не меняет.
//
// Это запасной путь: живые обновления идут каналом §15, а опрос раз в 15 секунд
// нужен там, где канал не открылся. Чужой сеанс отвечает 404, а не 403:
// существование чужой зарядки — тоже сведения о человеке.
import type { NextRequest } from "next/server";
import { notFound, ok, sessionUser, unauthorized } from "@/lib/exchange/api";
import { readDriverSession } from "@/lib/emsp/driver-sessions";
import { buildSessionView } from "@/lib/emsp/session-view";

export async function GET(_req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const { id } = await ctx.params;
  const row = await readDriverSession(user.id, id);
  if (!row) return notFound("SESSION_UNKNOWN");

  return ok({ session: buildSessionView(row, new Date()) });
}
