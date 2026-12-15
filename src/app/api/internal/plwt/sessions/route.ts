// GET /api/internal/plwt/sessions?status=awaiting,live — раздел 5.1 поручения.
//
// Это не публичный API: сюда ходит только оракул команды Trientes, и только с
// 127.0.0.1. Правила доступа — в `src/lib/plwt/oracle-auth.ts`.
import type { NextRequest } from "next/server";
import type { PlwtSessionStatus } from "@prisma/client";
import { fail } from "@/lib/exchange/api";
import { listSessions, oracleView } from "@/lib/plwt/hold-service";
import { oracleGet, oracleGuard } from "@/lib/plwt/route-helpers";

export const dynamic = "force-dynamic";

const GROUPS: Record<string, PlwtSessionStatus[]> = {
  awaiting: ["AWAITING_HOLD"],
  live: ["ACTIVE", "FINISHING"],
};

export async function GET(request: NextRequest) {
  const refused = oracleGuard(request);
  if (refused) return refused;

  const raw = request.nextUrl.searchParams.get("status");
  const asked = raw ? raw.split(",").map((s) => s.trim()).filter(Boolean) : Object.keys(GROUPS);
  const unknown = asked.filter((group) => !(group in GROUPS));
  if (unknown.length > 0) {
    return fail(`Unknown status group: ${unknown.join(", ")}`, 400);
  }

  const statuses = [...new Set(asked.flatMap((group) => GROUPS[group]))];
  return oracleGet(request, async () => ({
    sessions: (await listSessions({ statuses })).map(oracleView),
  }));
}
