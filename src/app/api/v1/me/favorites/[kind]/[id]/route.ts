// PUT, DELETE /v1/me/favorites/{kind}/{id} — звезда на объекте или зарядке.
//
// `PUT`, а не «переключить»: клиент говорит, чего хочет, и повтор ничего не
// ломает. Переключатель по второму нажатию снял бы то, что человек хотел
// поставить.

import type { NextRequest } from "next/server";
import { fail, ok, sessionUser, unauthorized } from "@/lib/exchange/api";
import { addFavorite, removeFavorite, type FavoriteKind } from "@/lib/favorites";

type Params = { params: Promise<{ kind: string; id: string }> };

function parseKind(kind: string): FavoriteKind | null {
  return kind === "producer" || kind === "charger" ? kind : null;
}

export async function PUT(_req: NextRequest, { params }: Params) {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const { kind, id } = await params;
  const parsed = parseKind(kind);
  if (!parsed) return fail("kind must be producer or charger", 400);

  try {
    await addFavorite(parsed, user.id, id);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // «Такого объекта в каталоге нет» — это 404, а не ошибка запроса.
    return fail(message.slice(0, 200), /unknown|not found|no such/i.test(message) ? 404 : 400);
  }
  return ok({ favorited: true, kind: parsed, id });
}

export async function DELETE(_req: NextRequest, { params }: Params) {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const { kind, id } = await params;
  const parsed = parseKind(kind);
  if (!parsed) return fail("kind must be producer or charger", 400);

  await removeFavorite(parsed, user.id, id);
  return ok({ favorited: false, kind: parsed, id });
}
