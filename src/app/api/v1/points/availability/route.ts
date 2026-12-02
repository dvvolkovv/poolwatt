// §27 — «что сейчас свободно» коротким ответом, для опроса раз в минуту.
//
// Открыт без входа: занятость пункта — публичный факт, его видно на карте.
// Платит за экономию ETag: телефон присылает `If-None-Match`, и пока ничего
// не поменялось, получает `304` без тела.

import { NextRequest, NextResponse } from "next/server";
import {
  availabilityEtag,
  parseIds,
  readAvailability,
} from "@/lib/points/availability-snapshot";

export async function GET(req: NextRequest) {
  const ids = parseIds(req.nextUrl.searchParams.get("ids"));
  if (ids.length === 0) {
    return NextResponse.json({ error: "ids required" }, { status: 400 });
  }

  const points = await readAvailability(ids);
  const etag = availabilityEtag(points);

  // Кэшировать посредникам нельзя: занятость чужого пункта живёт минуту.
  const headers = {
    ETag: etag,
    "Cache-Control": "private, no-cache",
  };

  if (req.headers.get("if-none-match") === etag) {
    return new NextResponse(null, { status: 304, headers });
  }
  return NextResponse.json({ points }, { headers });
}
