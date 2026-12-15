// POST /api/internal/plwt/sessions/{id}/sim-meter — раздел 5.6 поручения.
//
// Имитатор зарядника, и только он: работает лишь на пункте из
// `PLWT_SIM_POINT_ID` и только для сеанса с `simulated = true`. Настоящее
// оборудование по-прежнему шлёт показания своим ключом пункта и подписью
// HMAC — этот путь его не заменяет.
import type { NextRequest } from "next/server";
import { z } from "zod";
import { simMeter } from "@/lib/plwt/hold-service";
import { oraclePost } from "@/lib/plwt/route-helpers";

export const dynamic = "force-dynamic";

const Body = z.object({
  kwhTotal: z.number().positive(),
  powerKw: z.number().nonnegative(),
});

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return oraclePost({
    request,
    endpoint: "POST /api/internal/plwt/sessions/sim-meter",
    schema: Body,
    run: async (body) => ({
      status: 200,
      data: {
        session: await simMeter({
          sessionId: id,
          kwhTotal: body.kwhTotal,
          powerKw: body.powerKw,
        }),
      },
    }),
  });
}
