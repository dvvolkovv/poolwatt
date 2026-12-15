// POST /api/internal/plwt/sessions/{id}/settled — раздел 5.5 поручения.
// Сеть закрыла удержание: остаток она вернула водителю сама. Отсюда чек §46.
import type { NextRequest } from "next/server";
import { z } from "zod";
import { settleSession } from "@/lib/plwt/hold-service";
import { buildPlwtReceipt } from "@/lib/plwt/receipt";
import { oraclePost } from "@/lib/plwt/route-helpers";

export const dynamic = "force-dynamic";

const Body = z.object({
  capturedUnits: z.number().int().nonnegative(),
  refundedUnits: z.number().int().nonnegative(),
  closeBlock: z.number().int().nonnegative(),
  closeTx: z.string().min(1).max(190),
  closeReason: z.enum(["Closed", "Expired"]),
});

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return oraclePost({
    request,
    endpoint: "POST /api/internal/plwt/sessions/settled",
    schema: Body,
    run: async (body) => {
      const session = await settleSession({
        sessionId: id,
        capturedUnits: BigInt(body.capturedUnits),
        refundedUnits: BigInt(body.refundedUnits),
        closeBlock: BigInt(body.closeBlock),
        closeTx: body.closeTx,
        closeReason: body.closeReason,
      });
      return { status: 200, data: { session, receipt: buildPlwtReceipt(session) } };
    },
  });
}
