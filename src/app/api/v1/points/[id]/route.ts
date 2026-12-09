// GET, PATCH /v1/points/{id} — мастер пункта, ТЗ §29, O-7.
//
// GET отдаёт пункт целиком вместе с тем, чего ему не хватает для отправки на
// проверку: клиент не должен считать обязательные поля §29.4 сам, иначе он
// разойдётся с нами. PATCH — один шаг мастера, та же схема, что у страницы
// (`src/lib/points/point-step-schema.ts`).
//
// §29.5 живёт глубже, в `savePointStep`: правка адреса или оборудования у
// опубликованного пункта возвращает его на проверку, правка цены — нет.

import type { NextRequest } from "next/server";
import { fail, notFound, ok, parseBody, staffUser } from "@/lib/exchange/api";
import { PointError, savePointStep, type StepName } from "@/lib/points/point-service";
import { stepBodySchema } from "@/lib/points/point-step-schema";
import { readPointDraft } from "@/lib/cabinet/point-draft";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const { id } = await params;
  const point = await readPointDraft(id, { id: actor.user.id, role: actor.user.role });
  return point ? ok({ point }) : notFound();
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const actor = await staffUser();
  if ("response" in actor) return actor.response;

  const { id } = await params;
  const parsed = await parseBody(req, stepBodySchema);
  if ("response" in parsed) return parsed.response;

  try {
    await savePointStep(id, actor.user.id, parsed.data.step as StepName, parsed.data.payload);
  } catch (err) {
    if (err instanceof PointError) {
      return fail(err.message, /not found|Not your network/i.test(err.message) ? 404 : 400);
    }
    throw err;
  }

  // Отдаём пункт целиком: клиент мастера рисует следующий шаг от него, и
  // второй запрос за тем же состоянием ему незачем.
  const point = await readPointDraft(id, { id: actor.user.id, role: actor.user.role });
  return point ? ok({ point }) : notFound();
}
