// POST /v1/points — ТЗ §29.2, O-7.
//
// Черновик пункта. §29.2 требует, чтобы строка существовала до первого
// заполненного поля: тогда закрытая вкладка ничего не теряет, а «автосохра-
// нение» — это просто следующий шаг, пишущий в неё (`PATCH /v1/points/{id}`).
//
// Денег и энергии метод не двигает, поэтому `Idempotency-Key` не требуется:
// повтор заведёт второй черновик, и владелец его сотрёт.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, ok, parseBody, staffUser } from "@/lib/exchange/api";
import { PointError, createDraftPoint } from "@/lib/points/point-service";
import { POINT_TYPES } from "@/lib/points/point-step-schema";

const bodySchema = z.object({
  operatorId: z.string().min(1),
  type: z.enum(POINT_TYPES),
  name: z.string().trim().min(2).max(160),
});

export async function POST(req: NextRequest) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  try {
    const point = await createDraftPoint(
      parsed.data.operatorId,
      actor.user.id,
      parsed.data.type,
      parsed.data.name,
    );
    return ok(
      {
        point: {
          id: point.id,
          operatorId: point.operatorId,
          name: point.name,
          type: point.type,
          status: point.status,
        },
      },
      201,
    );
  } catch (err) {
    if (err instanceof PointError) {
      // Чужая сеть и несуществующая сеть отвечают одинаково: подтверждать
      // постороннему, что сеть есть, — само по себе ответ.
      return fail(err.message, /not found|Not your network/i.test(err.message) ? 404 : 400);
    }
    throw err;
  }
}
