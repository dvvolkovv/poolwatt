// POST /v1/routes/plan — ТЗ §35, §32.1: станции по пути с учётом запаса хода.
//
// Метод назван в ТЗ (§35, «Новые методы API»), и до сих пор его не было.
// Денег и энергии он не двигает, ключа идемпотентности не требует — как
// `POST /v1/pipeline` и `GET` книги заявок.

import type { NextRequest } from "next/server";
import { z } from "zod";
import { fail, ok, parseBody, sessionUser, unauthorized } from "@/lib/exchange/api";
import { findPlaces } from "@/lib/navigator/geocode";
import { planRouteForDriver } from "@/lib/navigator/route-plan";

const centre = z.object({
  lat: z.number().min(-90).max(90),
  lng: z.number().min(-180).max(180),
});

const schema = z.object({
  from: centre,
  // Либо координаты конца, либо его название — водитель вводит то, что знает.
  to: centre.optional(),
  toQuery: z.string().trim().min(2).max(200).optional(),
  /** §32.1 «по введённому запасу хода», км. */
  rangeKm: z.number().positive().max(2000).nullable().optional(),
  corridorKm: z.number().positive().max(100).optional(),
  connector: z.string().trim().min(1).max(40).nullable().optional(),
  minPowerKw: z.number().positive().max(1000).nullable().optional(),
  freeOnly: z.boolean().optional(),
});

export async function POST(req: NextRequest) {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const parsed = await parseBody(req, schema);
  if ("response" in parsed) return parsed.response;
  const body = parsed.data;

  let to = body.to;
  let toLabel: string | null = null;
  if (!to) {
    if (!body.toQuery) return fail("either to or toQuery is required", 400);
    const places = await findPlaces(body.toQuery);
    if (places.length === 0) return fail("no such place", 404);
    to = { lat: places[0].lat, lng: places[0].lng };
    toLabel = places[0].label;
  }

  const plan = await planRouteForDriver({
    from: body.from,
    to,
    rangeKm: body.rangeKm ?? null,
    corridorKm: body.corridorKm,
    connector: body.connector ?? null,
    minPowerKw: body.minPowerKw ?? null,
    freeOnly: body.freeOnly ?? false,
  });

  return ok({
    // Расстояние по прямой: дорожного маршрутизатора у нас нет, и выдавать
    // прямую за дорогу нельзя — это сказано и здесь, и на экране.
    straightLine: true,
    to: { ...to, label: toLabel },
    distanceKm: Number(plan.distanceKm.toFixed(1)),
    rangeKm: plan.rangeKm,
    usableKm: plan.usableKm == null ? null : Number(plan.usableKm.toFixed(1)),
    needsStop: plan.needsStop,
    recommendedId: plan.recommendedId,
    stops: plan.stops.map((stop) => ({
      id: stop.id,
      name: stop.point.name,
      operatorName: stop.point.operatorName,
      city: stop.point.city,
      latitude: stop.point.latitude,
      longitude: stop.point.longitude,
      priceFiat: stop.point.priceFiat,
      priceTokens: stop.point.priceTokens,
      currency: stop.point.currency,
      connectors: stop.point.connectors,
      progressKm: Number(stop.progressKm.toFixed(1)),
      detourKm: Number(stop.detourKm.toFixed(1)),
      reachable: stop.reachable,
    })),
  });
}
