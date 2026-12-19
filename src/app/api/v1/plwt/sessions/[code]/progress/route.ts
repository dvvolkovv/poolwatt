// GET /api/v1/plwt/sessions/{code}/progress — ход сессии PLWT для кошелька
// Trientes, без cookie и токена. Договор и предел — в `lib/plwt/progress.ts`.
import type { NextRequest } from "next/server";
import { progressResponse } from "@/lib/plwt/progress";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return progressResponse(request.headers, code);
}
