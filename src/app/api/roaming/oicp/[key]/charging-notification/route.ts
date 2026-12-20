// POST /api/roaming/oicp/{ключ}/charging-notification — `eRoamingChargingNotification`.
//
// Адрес называется хабу при онбординге. Тайна в самом адресе — вся проверка
// отправителя, какая есть до клиентского сертификата mTLS; разбор решения — в
// `src/lib/emsp/oicp/inbound-auth.ts`.
import type { NextRequest } from "next/server";

import { hubInbound } from "@/lib/emsp/oicp/inbound-route";
import { receiveChargingNotification } from "@/lib/emsp/oicp/inbound";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  return hubInbound({
    request,
    key,
    module: "Sessions",
    action: "chargingNotification",
    receive: (raw) => receiveChargingNotification(raw),
  });
}
