// DELETE /v1/charger-operators/{id}/claim — ТЗ §28, O-7.
//
// Отвязать сеть от себя. Сама сеть остаётся: её карточку видят водители, а
// заявить её может кто-то другой — тем же письмом с кодом на адрес в домене
// сети.

import type { NextRequest } from "next/server";
import { fail, notFound, ok, staffUser } from "@/lib/exchange/api";
import { prisma } from "@/lib/prisma";

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const { id } = await params;
  const operator = await prisma.chargerOperator.findUnique({
    where: { id },
    select: { claimedById: true },
  });
  if (!operator) return notFound();
  if (operator.claimedById !== actor.user.id) return fail("Not your network", 403);

  await prisma.chargerOperator.update({
    where: { id },
    data: { claimedById: null, claimedAt: null },
  });

  return ok({ unlinked: true });
}
