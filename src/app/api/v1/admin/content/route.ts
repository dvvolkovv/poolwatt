// GET /v1/admin/content?status= — ТЗ §41, O-7.
//
// Очередь материалов партнёров. По умолчанию — на модерации.

import type { NextRequest } from "next/server";
import { MarketingStatus } from "@prisma/client";
import { fail, forbidden, ok, operatorUser } from "@/lib/exchange/api";
import { readContentQueue } from "@/lib/admin/queues";

export async function GET(req: NextRequest) {
  const operator = await operatorUser();
  if (!operator) return forbidden("Operator role required");

  const raw = new URL(req.url).searchParams.get("status") ?? MarketingStatus.REVIEW;
  if (!Object.values(MarketingStatus).includes(raw as MarketingStatus)) {
    return fail(`status must be one of ${Object.values(MarketingStatus).join(", ")}`, 400);
  }

  return ok({ content: await readContentQueue(raw as MarketingStatus) });
}
