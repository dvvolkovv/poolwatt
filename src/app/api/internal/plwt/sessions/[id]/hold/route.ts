// POST /api/internal/plwt/sessions/{id}/hold — раздел 5.2 поручения.
//
// Оракул увидел удержание в сети и спрашивает, брать его или нет. Решение
// принимает сайт под блокировкой строки; на отказ оракул закроет удержание
// сам, и водитель получит всё назад.
//
// `ok` в теле — транспортное «запрос обработан», `accepted` — само решение.
import type { NextRequest } from "next/server";
import { z } from "zod";
import { acceptHold } from "@/lib/plwt/hold-service";
import { oraclePost } from "@/lib/plwt/route-helpers";

export const dynamic = "force-dynamic";

const Body = z.object({
  holdId: z.string().min(1).max(190),
  payer: z.string().min(1).max(190),
  amountUnits: z.number().int().positive(),
  /** Срок удержания — миллисекунды UTC. */
  expiresAt: z.number().int().positive(),
  block: z.number().int().nonnegative(),
  txIndex: z.number().int().nonnegative(),
  eventIndex: z.number().int().nonnegative(),
});

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return oraclePost({
    request,
    endpoint: "POST /api/internal/plwt/sessions/hold",
    schema: Body,
    run: async (body): Promise<{ status: number; data: Record<string, unknown> }> => {
      const verdict = await acceptHold({
        sessionId: id,
        holdId: body.holdId,
        payer: body.payer,
        amountUnits: BigInt(body.amountUnits),
        expiresAt: new Date(body.expiresAt),
        block: BigInt(body.block),
        txIndex: body.txIndex,
        eventIndex: body.eventIndex,
      });
      return verdict.accepted
        ? { status: 200, data: { accepted: true, plannedKwh: verdict.plannedKwh } }
        : { status: 409, data: { accepted: false, reason: verdict.reason } };
    },
  });
}
