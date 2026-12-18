// GET /v1/analytics/energy — ряды карты энергии подписчику (этап 5, часть «в»).
//
// Право `analytics` в токене само по себе ничего не открывает: доступ даёт
// действующая подписка, а глубину истории и форматы — её план. Обращение
// засчитывается до выдачи данных, одним шагом в базе: иначе предел обходился
// бы двумя одновременными запросами.
import type { NextRequest } from "next/server";

import { fail, ok, sessionUser, unauthorized } from "@/lib/exchange/api";
import { readEnergySeries } from "@/lib/analytics/series";
import {
  AnalyticsQuotaError,
  activeSubscription,
  chargeRequest,
} from "@/lib/analytics/subscription-service";
import { energyMapCsv, energyMapFilename } from "@/lib/landing/energy-export";

export async function GET(req: NextRequest) {
  const user = await sessionUser({ scope: "analytics" });
  if (!user) return unauthorized();

  const subscription = await activeSubscription(user.id);
  if (!subscription) {
    return fail(
      "no active analytics subscription: request one at /me/analytics",
      402,
    );
  }

  const csv = req.nextUrl.searchParams.get("format") === "csv";
  if (csv && !subscription.limits.csv) {
    return fail("this plan does not include file export", 403, {
      plan: subscription.plan.key,
    });
  }

  const asked = Number(req.nextUrl.searchParams.get("days") ?? "30");
  const days = Number.isFinite(asked) && asked > 0 ? Math.trunc(asked) : 30;

  try {
    await chargeRequest(subscription.id, subscription.plan.key);
  } catch (error) {
    if (error instanceof AnalyticsQuotaError) {
      return fail(error.message, 429, {
        dailyRequests: subscription.limits.dailyRequests,
      });
    }
    throw error;
  }

  const series = await readEnergySeries({
    days,
    breakdown: subscription.limits.breakdown,
    maxDays: subscription.limits.historyDays,
  });

  if (csv) {
    return new Response(energyMapCsv(series), {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="${energyMapFilename(series)}"`,
      },
    });
  }

  return ok({
    plan: subscription.plan.key,
    from: series.from.toISOString(),
    to: series.to.toISOString(),
    days: series.days,
    hiddenZones: series.hiddenZones,
    countries: series.countries,
    zones: series.zones.map((zone) => ({
      ...zone,
      priceAt: zone.priceAt?.toISOString() ?? null,
    })),
    hours: series.hours,
    daily: series.daily.map((row) => ({
      ...row,
      day: row.day.toISOString().slice(0, 10),
    })),
    kinds: series.kinds,
  });
}
