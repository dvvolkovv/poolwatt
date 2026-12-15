// POST /api/internal/plwt/sessions/{id}/stop — раздел 5.4 поручения.
// Оракул просит остановиться: за десять минут до срока удержания или при
// отказе сети. Повтор отвечает тем же и причину не переписывает.
import type { NextRequest } from "next/server";
import { z } from "zod";
import { requestStop } from "@/lib/plwt/hold-service";
import { oraclePost } from "@/lib/plwt/route-helpers";

export const dynamic = "force-dynamic";

const Body = z.object({ reason: z.string().min(1).max(190) });

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return oraclePost({
    request,
    endpoint: "POST /api/internal/plwt/sessions/stop",
    schema: Body,
    run: async (body) => ({
      status: 200,
      data: { session: await requestStop({ sessionId: id, reason: body.reason }) },
    }),
  });
}
