// DELETE /v1/push/tokens/{id} — выключить уведомления на этом устройстве (§25).
//
// Своё только: выключить чужое означало бы лишить человека уведомления об
// аварии на его же оборудовании. Чужое — 404, как у `device-keys`.

import { NextResponse } from "next/server";

import { notFound, sessionUser, unauthorized } from "@/lib/exchange/api";
import { revokePushToken } from "@/lib/push/token-store";

export async function DELETE(
  _req: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await sessionUser();
  if (!user) return unauthorized();
  const { id } = await params;
  if (!(await revokePushToken(user.id, id))) return notFound();
  return new NextResponse(null, { status: 204 });
}
