// GET /v1/analytics/me — что у меня за подписка: план, пределы, расход за
// сутки и срок (этап 5, часть «в» единого ТЗ).
//
// Отвечает и без подписки: «подписки нет» — это тоже ответ, по которому
// клиент понимает, что делать дальше, а не 404, в котором не разобраться.
import { fail, ok, sessionUser, unauthorized } from "@/lib/exchange/api";
import { ANALYTICS_PLANS, planPrice } from "@/lib/analytics/plans";
import {
  activeSubscription,
  dayStart,
} from "@/lib/analytics/subscription-service";
import { prisma } from "@/lib/prisma";

export async function GET() {
  const user = await sessionUser({ scope: "analytics" });
  if (!user) return unauthorized();

  const plans = ANALYTICS_PLANS.map((plan) => ({
    ...plan,
    // Цена есть только при открытом гейте оплаты; иначе её назначает владелец.
    price: planPrice(plan.key),
  }));

  const active = await activeSubscription(user.id);
  if (!active) {
    const pending = await prisma.analyticsSubscription.findFirst({
      where: { userId: user.id, status: "REQUESTED" },
      select: { id: true, plan: true, requestedAt: true },
    });
    return fail("no active analytics subscription", 402, {
      plans,
      request: pending
        ? { id: pending.id, plan: pending.plan, requestedAt: pending.requestedAt.toISOString() }
        : null,
    });
  }

  const usage = await prisma.analyticsUsage.findFirst({
    where: { subscriptionId: active.id, day: dayStart() },
    select: { requests: true },
  });
  const used = usage?.requests ?? 0;

  return ok({
    plan: active.plan.key,
    limits: active.limits,
    expiresAt: active.expiresAt?.toISOString() ?? null,
    usage: { used, left: Math.max(0, active.limits.dailyRequests - used) },
    plans,
  });
}
