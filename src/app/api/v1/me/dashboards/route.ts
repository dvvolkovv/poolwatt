// GET, PUT /v1/me/dashboards — ТЗ §30, §31, US-27, O-7.
//
// Панель виджетов пульта: какие плитки человек держит на своём пульте и под
// каким именем. Панель принадлежит человеку, а не объекту — он открывает
// один и тот же набор у любого своего накопителя. До этого прогона она
// складывалась только с нашей страницы.
//
// `PUT`, а не `POST`: то же имя второй раз — это правка той же панели, а не
// вторая панель с тем же названием. Так решено в сервисе.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, ok, parseBody, sessionUser, unauthorized } from "@/lib/exchange/api";
import { DashboardError, readLayouts, saveLayout } from "@/lib/dashboard/dashboard-service";
import { LayoutError } from "@/lib/dashboard/widgets";

const bodySchema = z.object({
  name: z.string().trim().min(1).max(40),
  widgets: z
    .array(z.object({ key: z.string().max(40), size: z.string().max(2) }))
    .min(1)
    .max(40),
  /** Панель, с которой пульт открывается; первая становится ею сама. */
  isDefault: z.boolean().optional(),
});

export async function GET() {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const layouts = await readLayouts(user.id);
  return ok({
    dashboards: layouts.map((l) => ({
      name: l.name,
      widgets: l.widgets,
      isDefault: l.isDefault,
      updatedAt: l.updatedAt.toISOString(),
    })),
  });
}

export async function PUT(req: NextRequest) {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const parsed = await parseBody(req, bodySchema);
  if ("response" in parsed) return parsed.response;

  try {
    const saved = await saveLayout({ userId: user.id, ...parsed.data });
    return ok({
      dashboard: { name: saved.name, widgets: saved.widgets, isDefault: saved.isDefault },
    });
  } catch (err) {
    // Неизвестная плитка или размер — ошибка запроса, а не поломка:
    // каталог виджетов меняется, и клиент должен узнать, чего в нём нет.
    if (err instanceof DashboardError || err instanceof LayoutError) {
      return fail(err.message, 400);
    }
    throw err;
  }
}
