// GET /v1/admin/build-requests?status= — ТЗ §50, O-7.

import type { NextRequest } from "next/server";
import { BuildRequestStatus } from "@prisma/client";
import { fail, forbidden, ok, operatorUser } from "@/lib/exchange/api";
import { readBuildRequestQueue } from "@/lib/admin/queues";

export async function GET(req: NextRequest) {
  const operator = await operatorUser();
  if (!operator) return forbidden("Operator role required");

  const raw = new URL(req.url).searchParams.get("status") ?? BuildRequestStatus.OPEN;
  if (!Object.values(BuildRequestStatus).includes(raw as BuildRequestStatus)) {
    return fail(`status must be one of ${Object.values(BuildRequestStatus).join(", ")}`, 400);
  }

  return ok({ requests: await readBuildRequestQueue(raw as BuildRequestStatus) });
}
