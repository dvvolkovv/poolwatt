// POST /api/roaming/oicp/{ключ}/authorize-start — `eRoamingAuthorizeStart`.
//
// Станция спрашивает, можно ли начать зарядку по этому токену. Сегодня ответ
// «нет» всегда: токенов мы не выдали ни одного, а удержать деньги нечем —
// причины и порядок в `receiveAuthorizeStart`.
import type { NextRequest } from "next/server";

import { hubInbound } from "@/lib/emsp/oicp/inbound-route";
import { receiveAuthorizeStart } from "@/lib/emsp/oicp/inbound";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest, { params }: { params: Promise<{ key: string }> }) {
  const { key } = await params;
  return hubInbound({
    request,
    key,
    module: "Authorization",
    action: "authorizeStart",
    receive: (raw) => receiveAuthorizeStart(raw),
  });
}
