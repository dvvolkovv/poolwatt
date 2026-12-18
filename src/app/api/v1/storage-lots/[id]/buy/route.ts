// POST /v1/storage-lots/{id}/buy — покупка лота хранилища из своей системы
// (этап 4 единого ТЗ, шаг 2: «покупают… через API биржи, автоматически»).
//
// Деньги уходят в резерв целиком, а списываются долями по мере поставки:
// платят за поставленное. `Idempotency-Key` обязателен — это движение денег.
import type { NextRequest } from "next/server";
import { z } from "zod";

import {
  domainError,
  fail,
  idempotencyKey,
  idempotent,
  parseBody,
  sessionUser,
  unauthorized,
} from "@/lib/exchange/api";
import { buyLot, readLotDeliveries } from "@/lib/storage/lot-service";

const bodySchema = z.object({
  /** Зачем берётся объём: «пик», «балансировка». Записывается как заметка. */
  purpose: z.string().trim().max(200).optional().nullable(),
});

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const user = await sessionUser({ scope: "wholesale" });
  if (!user) return unauthorized();

  const { id } = await params;
  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  const key = idempotencyKey(req);
  if (!key) return fail("Idempotency-Key header is required", 400);

  try {
    return await idempotent({
      endpoint: "POST /v1/storage-lots/{id}/buy",
      key,
      userKey: user.id,
      body: { id, ...parsed.data },
      run: async () => {
        const lot = await buyLot(user.id, id, {
          purpose: parsed.data.purpose ?? null,
          idempotencyKey: key,
        });
        return {
          status: 201,
          data: {
            lot: {
              id: lot.id,
              status: lot.status,
              offeredKwh: Number(lot.offeredKwh),
              deliveredKwh: Number(lot.deliveredKwh),
              pricePerKwh: Number(lot.pricePerKwh),
              currency: lot.currency,
              windowStart: lot.windowStart.toISOString(),
              windowEnd: lot.windowEnd.toISOString(),
              reservedFiat: Number(lot.reservedFiat),
            },
            deliveries: await readLotDeliveries(lot.id),
          },
        };
      },
    });
  } catch (err) {
    return domainError(err);
  }
}
