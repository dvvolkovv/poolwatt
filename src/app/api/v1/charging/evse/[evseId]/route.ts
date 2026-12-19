// GET /v1/charging/evse/{evse_id} — точка по идентификатору из QR (этап 1
// единого ТЗ, экран 4). Ничего не меняет.
//
// Идентификатор проходит через тот же разбор, что и сам QR: водитель вводит его
// руками в том виде, в каком он написан на корпусе, а каталог хранит форму
// хаба. Не идентификатор — 400 («это не код зарядки»), неизвестная точка — 404
// («такой у нас нет»); это два разных ответа водителю.
import type { NextRequest } from "next/server";
import { fail, notFound, ok, sessionUser, unauthorized } from "@/lib/exchange/api";
import { parseEvseQr } from "@/lib/emsp/evse-qr";
import { findRoamingEvse } from "@/lib/emsp/driver-catalogue";

export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ evseId: string }> },
) {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const { evseId } = await ctx.params;
  const parsed = parseEvseQr(decodeURIComponent(evseId));
  if (!parsed.ok) return fail(parsed.reason, 400);

  const found = await findRoamingEvse(parsed.evseId);
  if (!found) return notFound("EVSE_UNKNOWN");

  return ok({ location: found.location, evse: found.evse });
}
