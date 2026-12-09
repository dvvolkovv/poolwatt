// DELETE /v1/producers/{id}/claim — ТЗ §12, O-7.
//
// Отвязать объект от себя: кабинет закрывается, объект остаётся в общем
// списке биржи. То же, что у сети зарядок (§28), и тем же способом.

import type { NextRequest } from "next/server";
import { fail, ok, sessionUser, unauthorized } from "@/lib/exchange/api";
import { ProducerCardError, unlinkProducerClaim } from "@/lib/producers/producer-card";

export async function DELETE(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const { id } = await params;
  try {
    await unlinkProducerClaim(id, user.id);
  } catch (err) {
    if (err instanceof ProducerCardError) return fail(err.message, 404);
    throw err;
  }
  return ok({ unlinked: id });
}
