// POST /v1/marketing/content/{contentId}/submit — ТЗ §41, US-40, O-7.
//
// Черновик уходит на модерацию оператора (§9). Загрузка умеет отправить
// сразу (`submit: true`), но черновик, сделанный вчера, и черновик,
// вернувшийся с замечанием, отправляются именно этим методом.

import type { NextRequest } from "next/server";
import { cabinetError, ok, staffUser } from "@/lib/exchange/api";
import { submitForReview } from "@/lib/marketing/content-service";
import { sendContentSubmittedToOperator } from "@/lib/marketing/content-mail";

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ contentId: string }> },
) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const { contentId } = await params;
  try {
    const content = await submitForReview(contentId, actor.user.id);
    // §9 — оператор узнаёт, что появилось на проверку. Письмо никогда не
    // отменяет отправку.
    await sendContentSubmittedToOperator(content.id);
    return ok({
      content: {
        id: content.id,
        status: content.status,
        submittedAt: content.submittedAt?.toISOString() ?? null,
      },
    });
  } catch (err) {
    return cabinetError(err);
  }
}
