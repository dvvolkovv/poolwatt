// DELETE /v1/me/dashboards/{name} — ТЗ §30, US-27, O-7.
//
// Убрать панель. Имя — это и есть её ключ, поэтому адрес именной: панель с
// тем же именем у двух людей — две разные панели, и чужую не тронуть.

import type { NextRequest } from "next/server";
import { fail, ok, sessionUser, unauthorized } from "@/lib/exchange/api";
import { DashboardError, deleteLayout } from "@/lib/dashboard/dashboard-service";

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ name: string }> },
) {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const { name } = await params;
  try {
    await deleteLayout({ userId: user.id, name: decodeURIComponent(name) });
  } catch (err) {
    if (err instanceof DashboardError) return fail(err.message, 404);
    throw err;
  }
  return ok({ removed: name });
}
