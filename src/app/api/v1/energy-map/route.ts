// GET /v1/energy-map — карта энергии этапа 5 ТЗ: производство, накопление,
// потребление и профицит по регионам и часам. `?period=1|7|30` — окно в сутках,
// `&format=csv` — тот же ответ файлом.
//
// Без входа и намеренно: это витрина, которой лендинг показывает сеть, и в
// ответе нет ни одного объекта, участника или сделки поимённо — только
// совокупные ряды по зонам, странам и часам суток. Почасовой профиль зоны с
// малым числом объектов модуль не отдаёт вовсе (см. `MIN_ASSETS_FOR_HOURLY`).
// Продукт аналитики по подписке — ключи, тарифы и учёт обращений — часть 5-в.
import type { NextRequest } from "next/server";

import { ok } from "@/lib/exchange/api";
import { periodFrom, readEnergyAnalytics } from "@/lib/landing/energy-analytics";
import { energyMapCsv, energyMapFilename } from "@/lib/landing/energy-export";

export async function GET(req: NextRequest) {
  const period = periodFrom(req.nextUrl.searchParams.get("period"));
  const map = await readEnergyAnalytics(period);

  if (req.nextUrl.searchParams.get("format") === "csv") {
    return new Response(energyMapCsv(map), {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${energyMapFilename(map)}"`,
      },
    });
  }

  return ok({
    from: map.from.toISOString(),
    to: map.to.toISOString(),
    days: map.days,
    hiddenZones: map.hiddenZones,
    countries: map.countries,
    zones: map.zones.map((zone) => ({
      ...zone,
      priceAt: zone.priceAt?.toISOString() ?? null,
    })),
    hours: map.hours,
  });
}
