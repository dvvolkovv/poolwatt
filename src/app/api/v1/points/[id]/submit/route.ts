// POST /v1/points/{id}/submit — ТЗ §29.4, O-7.
//
// Отправить пункт на проверку оператора. Обязательные поля проверяются здесь
// же и возвращаются списком: это тот же `missingRequiredFields`, который
// показывает страница мастера, а не вторая его копия.

import type { NextRequest } from "next/server";
import { fail, ok, staffUser } from "@/lib/exchange/api";
import {
  PointError,
  missingRequiredFields,
  submitPointForReview,
} from "@/lib/points/point-service";
import { sendPointSubmittedToAdmin } from "@/lib/points/point-mail";

export async function POST(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const { id } = await params;
  try {
    const missing = await missingRequiredFields(id);
    if (missing.length > 0) {
      return fail("required fields are still missing", 422, { missing });
    }
    const point = await submitPointForReview(id, actor.user.id);
    // §4 — оператор узнаёт, что появилось, что смотреть. Письмо никогда не
    // отменяет отправку.
    await sendPointSubmittedToAdmin({ pointId: point.id, name: point.name });
    return ok({
      point: {
        id: point.id,
        status: point.status,
        submittedAt: point.submittedAt?.toISOString() ?? null,
      },
    });
  } catch (err) {
    if (err instanceof PointError) {
      return fail(err.message, /not found|Not your network/i.test(err.message) ? 404 : 400);
    }
    throw err;
  }
}
