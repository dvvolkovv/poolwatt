// GET /v1/storage-lots — доска открытых лотов хранилищ (этап 4 единого ТЗ:
// «сетевые и сбытовые компании покупают энергию из хранилищ в нужные им часы…
// через API биржи, автоматически»).
//
// Читать доску может любой, у кого есть ключ с правом `wholesale`: лот — это
// публичное предложение, и прятать его от покупателя незачем. В ответе нет ни
// одного чужого объекта и ни одного показания: только окно, объём, цена, ник
// продавца и его надёжность по закрытым лотам.
import type { NextRequest } from "next/server";

import { ok, sessionUser, unauthorized } from "@/lib/exchange/api";
import { gridSalesOpen } from "@/lib/exchange/gates";
import { readOpenLots } from "@/lib/storage/lot-service";

function dateParam(value: string | null): Date | undefined {
  if (!value) return undefined;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? undefined : at;
}

export async function GET(req: NextRequest) {
  const user = await sessionUser({ scope: "wholesale" });
  if (!user) return unauthorized();

  const params = req.nextUrl.searchParams;
  const lots = await readOpenLots({
    zoneCode: params.get("zone") ?? undefined,
    from: dateParam(params.get("from")),
    to: dateParam(params.get("to")),
    limit: Number(params.get("limit") ?? "100") || 100,
  });

  return ok({
    lots,
    // Главная оговорка продукта, и она идёт в каждом ответе, а не в сноске на
    // сайте: поставка кончается кошельком участника площадки. Продажа в сеть и
    // на балансирующий рынок требует статуса агрегатора у оператора сети.
    delivery: gridSalesOpen() ? "grid" : "registry",
    note: gridSalesOpen()
      ? "Lots may be delivered to the grid in countries where Poolwatt holds aggregator status."
      : "A lot is delivered as kWh batches to the buyer's Poolwatt wallet. Selling into the grid or the balancing market is closed: Poolwatt holds no aggregator status yet.",
  });
}
