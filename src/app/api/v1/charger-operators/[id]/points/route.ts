// GET /v1/charger-operators/{id}/points — ТЗ §29, §47, O-7.
//
// Пункты сети так, как их видит звонящий: владельцу все, сотруднику — только
// отданные ему (§47). Правило одно и то же у страницы кабинета и у этого
// метода, поэтому оно живёт в `src/lib/cabinet/network-view.ts`.

import type { NextRequest } from "next/server";
import { notFound, ok, staffUser } from "@/lib/exchange/api";
import { readNetworkPoints } from "@/lib/cabinet/network-view";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const { id } = await params;
  const points = await readNetworkPoints(id, {
    id: actor.user.id,
    role: actor.user.role,
  });
  // Сеть, в которой звонящему не видно ни одного пункта, для него не
  // существует — так же, как для страницы кабинета.
  return points ? ok({ points }) : notFound();
}
