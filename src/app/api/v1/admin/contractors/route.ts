// GET /v1/admin/contractors?status= — ТЗ §50, §9, O-7.

import type { NextRequest } from "next/server";
import { ContractorStatus } from "@prisma/client";
import { fail, forbidden, ok, operatorUser } from "@/lib/exchange/api";
import { readContractorQueue } from "@/lib/admin/queues";

export async function GET(req: NextRequest) {
  const operator = await operatorUser();
  if (!operator) return forbidden("Operator role required");

  const raw = new URL(req.url).searchParams.get("status") ?? ContractorStatus.PENDING;
  if (!Object.values(ContractorStatus).includes(raw as ContractorStatus)) {
    return fail(`status must be one of ${Object.values(ContractorStatus).join(", ")}`, 400);
  }

  return ok({ contractors: await readContractorQueue(raw as ContractorStatus) });
}
