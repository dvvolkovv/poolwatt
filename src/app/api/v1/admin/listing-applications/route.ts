// GET /v1/admin/listing-applications?status= — ТЗ §4, §12, US-02, O-7.
//
// Очередь заявок на листинг. Решение по заявке принимает уже существующий
// `PATCH /v1/listing-applications/{id}/decision` — второго места для него не
// делаем.

import type { NextRequest } from "next/server";
import { ListingApplicationStatus } from "@prisma/client";
import { fail, forbidden, ok, operatorUser } from "@/lib/exchange/api";
import { readListingQueue } from "@/lib/admin/queues";

export async function GET(req: NextRequest) {
  const operator = await operatorUser();
  if (!operator) return forbidden("Operator role required");

  const raw =
    new URL(req.url).searchParams.get("status") ?? ListingApplicationStatus.SUBMITTED;
  if (!Object.values(ListingApplicationStatus).includes(raw as ListingApplicationStatus)) {
    return fail(
      `status must be one of ${Object.values(ListingApplicationStatus).join(", ")}`,
      400,
    );
  }

  return ok({ applications: await readListingQueue(raw as ListingApplicationStatus) });
}
