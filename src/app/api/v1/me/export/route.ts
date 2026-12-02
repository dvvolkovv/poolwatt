// GET /v1/me/export — §10 GDPR, статья 20: свои данные файлом.
//
// Отдаётся вложением, а не страницей: это файл, который человек уносит, и
// открыть его можно чем угодно. Своё и только своё — выгрузка собирается по
// идентификатору из сессии, параметра здесь нет и быть не может.

import { NextResponse } from "next/server";
import { sessionUser, unauthorized } from "@/lib/exchange/api";
import { exportPersonalData } from "@/lib/privacy/export-service";

export async function GET() {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const data = await exportPersonalData(user.id);
  const day = new Date().toISOString().slice(0, 10);
  return new NextResponse(JSON.stringify(data, null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="poolwatt-${user.username}-${day}.json"`,
      "Cache-Control": "no-store",
    },
  });
}
