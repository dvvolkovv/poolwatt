// GET /v1/admin/points?status= — ТЗ §29.4, US-24, O-7.
//
// Очередь карточек пунктов. По умолчанию — те, что ждут решения: страница
// открывается так же.

import type { NextRequest } from "next/server";
import { PointStatus } from "@prisma/client";
import { fail, forbidden, ok, operatorUser } from "@/lib/exchange/api";
import { readPointQueue } from "@/lib/admin/queues";

export async function GET(req: NextRequest) {
  const operator = await operatorUser();
  if (!operator) return forbidden("Operator role required");

  const raw = new URL(req.url).searchParams.get("status") ?? PointStatus.REVIEW;
  if (!Object.values(PointStatus).includes(raw as PointStatus)) {
    return fail(`status must be one of ${Object.values(PointStatus).join(", ")}`, 400);
  }

  return ok({ points: await readPointQueue(raw as PointStatus) });
}
