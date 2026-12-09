// GET /v1/me/favorites — избранное: объекты и зарядки, помеченные звездой.

import { ok, sessionUser, unauthorized } from "@/lib/exchange/api";
import { readFavoriteChargers, readFavoriteProducers } from "@/lib/favorites";

export async function GET() {
  const user = await sessionUser();
  if (!user) return unauthorized();

  const [producers, chargers] = await Promise.all([
    readFavoriteProducers(user.id),
    readFavoriteChargers(user.id),
  ]);

  return ok({
    producers: producers.map((p) => ({
      id: p.id,
      handle: p.handle,
      displayName: p.displayName,
      city: p.city,
      country: p.country,
    })),
    chargers: chargers.map((c) => ({
      id: c.id,
      title: c.title,
      operator: c.operator,
      city: c.city,
      country: c.country,
      maxPowerKw: c.maxPowerKw,
    })),
  });
}
