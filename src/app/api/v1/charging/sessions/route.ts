// GET /v1/charging/sessions — история зарядок водителя (этап 1 единого ТЗ,
// экран 8), в JSON или CSV. Ничего не меняет.
//
// Выгрузка идёт тем же читателем, что и страница: разойдись они — человек
// сверял бы экран с файлом и не сходился.
import type { NextRequest } from "next/server";
import { ok, sessionUser, unauthorized } from "@/lib/exchange/api";
import { readDriverSessions, HISTORY_PAGE } from "@/lib/emsp/driver-sessions";
import { renderSessionsCsv } from "@/lib/emsp/driver-sessions-csv";

/** Сколько строк уходит в файл за раз: выгрузка — не страница. */
const EXPORT_LIMIT = 1000;

function date(raw: string | null): Date | undefined {
  if (!raw) return undefined;
  const value = new Date(raw);
  return Number.isNaN(value.getTime()) ? undefined : value;
}

export async function GET(req: NextRequest) {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const params = req.nextUrl.searchParams;
  const from = date(params.get("from"));
  const to = date(params.get("to"));
  const csv = params.get("format") === "csv";

  const page = await readDriverSessions(user.id, {
    from,
    to,
    take: csv ? EXPORT_LIMIT : HISTORY_PAGE,
    cursor: csv ? null : params.get("cursor"),
  });

  if (!csv) return ok({ sessions: page.rows, nextCursor: page.nextCursor });

  return new Response(renderSessionsCsv(page.rows), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": 'attachment; filename="poolwatt-roaming-sessions.csv"',
    },
  });
}
