// GET /v1/charger-operators/me — ТЗ §28, O-7.
//
// Сети, которые этот человек заявил своими. Первая дверь кабинета сети для
// небраузерного клиента: без неё он не знает ни одного `operatorId`, а все
// остальные методы кабинета начинаются с него.

import { ok, staffUser } from "@/lib/exchange/api";
import { readMyNetworks } from "@/lib/cabinet/network-view";

export async function GET() {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  return ok({ networks: await readMyNetworks(actor.user.id) });
}
