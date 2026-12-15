// POST /api/internal/plwt/sessions/{id}/captured — раздел 5.3 поручения.
// Оракул списал очередной киловатт-час с удержания. Только для показа:
// «списано N PLWT» на терминале, и только вверх.
import type { NextRequest } from "next/server";
import { z } from "zod";
import { recordCaptured } from "@/lib/plwt/hold-service";
import { oraclePost } from "@/lib/plwt/route-helpers";

export const dynamic = "force-dynamic";

const Body = z.object({
  capturedUnits: z.number().int().nonnegative(),
  block: z.number().int().nonnegative(),
  tx: z.string().min(1).max(190),
});

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return oraclePost({
    request,
    endpoint: "POST /api/internal/plwt/sessions/captured",
    schema: Body,
    run: async (body) => ({
      status: 200,
      data: {
        session: await recordCaptured({
          sessionId: id,
          capturedUnits: BigInt(body.capturedUnits),
          block: BigInt(body.block),
          tx: body.tx,
        }),
      },
    }),
  });
}
