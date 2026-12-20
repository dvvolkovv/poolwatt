// POST /api/roaming/oicp/{ключ}/charge-detail-record — `eRoamingChargeDetailRecord`.
//
// Итоговая запись — единственное основание списания, поэтому ответ по существу
// тут важнее всего: «не берём» значит, что хаб доставит её снова, а «берём» —
// что деньги считаются посчитанными.
import type { NextRequest } from "next/server";

import { hubInbound } from "@/lib/emsp/oicp/inbound-route";
import { receiveChargeDetailRecord } from "@/lib/emsp/oicp/inbound";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  return hubInbound({
    request,
    key,
    module: "CDRs",
    action: "chargeDetailRecord",
    receive: (raw) => receiveChargeDetailRecord(raw),
  });
}
