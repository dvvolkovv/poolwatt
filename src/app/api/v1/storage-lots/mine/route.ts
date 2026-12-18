// GET /v1/storage-lots/mine — свои лоты: что я продаю и что я купил, с
// поставками по каждому купленному (этап 4 единого ТЗ).
import { ok, sessionUser, unauthorized } from "@/lib/exchange/api";
import { readLotDeliveries, readMyLots } from "@/lib/storage/lot-service";

export async function GET() {
  const user = await sessionUser({ scope: "wholesale" });
  if (!user) return unauthorized();

  const mine = await readMyLots(user.id);
  const buying = await Promise.all(
    mine.buying.map(async (lot) => ({ ...lot, deliveries: await readLotDeliveries(lot.id) })),
  );

  return ok({ selling: mine.selling, buying });
}
