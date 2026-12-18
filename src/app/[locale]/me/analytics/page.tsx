// Витрина продукта аналитики — этап 5, часть «в» единого ТЗ.
//
// Что здесь есть: что входит в продукт, три тарифа с их пределами, состояние
// своей заявки или подписки, расход за сутки и готовый пример обращения к API.
//
// Чего здесь нет намеренно: кнопки «купить». Гейт `analyticsBillingOpen`
// закрыт — эквайринга нет, цену подписки назначает владелец, — поэтому доступ
// выдаёт оператор по заявке, как листинг. Нарисовать цену и кнопку оплаты
// значило бы пообещать покупку, которой нет.

import { getTranslations, setRequestLocale } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";

import { AnalyticsRequestForm } from "@/components/analytics/request-form";
import { ANALYTICS_PLANS, analyticsBillingOpen, planPrice } from "@/lib/analytics/plans";
import {
  activeSubscription,
  dayStart,
} from "@/lib/analytics/subscription-service";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export default async function AnalyticsPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);

  const session = await auth();
  if (!session?.user) redirect(`/${locale}/login?callbackUrl=/${locale}/me/analytics`);

  const t = await getTranslations("analytics");

  const [active, pending] = await Promise.all([
    activeSubscription(session.user.id),
    prisma.analyticsSubscription.findFirst({
      where: { userId: session.user.id, status: "REQUESTED" },
      select: { id: true, plan: true, requestedAt: true },
    }),
  ]);

  const usage = active
    ? await prisma.analyticsUsage.findFirst({
        where: { subscriptionId: active.id, day: dayStart() },
        select: { requests: true },
      })
    : null;
  const used = usage?.requests ?? 0;

  const billing = analyticsBillingOpen();
  const num = (value: number) => value.toLocaleString("en-US");
  const date = (at: Date) => at.toISOString().slice(0, 10);

  const head = "px-4 py-3 font-medium text-[11px] uppercase tracking-[0.18em] text-muted";
  const cell = "num px-4 py-3 text-right whitespace-nowrap";

  return (
    <main className="bg-bg min-h-[calc(100vh-4rem)]">
      <div className="max-w-[1100px] mx-auto px-4 md:px-12 py-12 md:py-16">
        <header className="mb-8 max-w-3xl">
          <h1 className="text-[28px] md:text-[40px] font-bold tracking-[-0.02em]">
            {t("title")}
          </h1>
          <p className="text-muted mt-3 text-[15px] leading-[1.6] font-light">
            {t("lead")}
          </p>
        </header>

        <section className="mb-10 max-w-3xl">
          <h2 className="text-[18px] font-semibold mb-3">{t("included.title")}</h2>
          <ul className="space-y-2 text-[14px] font-light">
            {["daily", "hours", "kinds", "zones", "export"].map((key) => (
              <li key={key} className="flex gap-2">
                <span aria-hidden className="text-accent">
                  —
                </span>
                <span>{t(`included.${key}`)}</span>
              </li>
            ))}
          </ul>
        </section>

        <section className="mb-10">
          <h2 className="text-[18px] font-semibold mb-3">{t("plans.title")}</h2>
          <div
            data-testid="analytics-plans"
            className="rounded-lg border border-hairline bg-card overflow-x-auto"
          >
            <table className="w-full text-left">
              <thead>
                <tr className="border-b border-hairline">
                  <th className={head}>{t("plans.plan")}</th>
                  <th className={`${head} text-right`}>{t("plans.history")}</th>
                  <th className={`${head} text-right`}>{t("plans.requests")}</th>
                  <th className={`${head} text-right`}>{t("plans.csv")}</th>
                  <th className={`${head} text-right`}>{t("plans.breakdown")}</th>
                  <th className={`${head} text-right`}>{t("plans.price")}</th>
                </tr>
              </thead>
              <tbody>
                {ANALYTICS_PLANS.map((plan) => {
                  const price = planPrice(plan.key);
                  return (
                    <tr key={plan.key} className="border-b border-hairline last:border-0">
                      <td className="px-4 py-3">
                        <div className="font-semibold">{t(`plans.name.${plan.key}`)}</div>
                        <div className="text-[12px] text-muted">
                          {t(`plans.for.${plan.key}`)}
                        </div>
                      </td>
                      <td className={cell}>{t("plans.days", { count: plan.historyDays })}</td>
                      <td className={cell}>{num(plan.dailyRequests)}</td>
                      <td className={cell}>{plan.csv ? t("yes") : "—"}</td>
                      <td className={cell}>{plan.breakdown ? t("yes") : "—"}</td>
                      <td className={cell}>
                        {price ? `${price.amount} ${price.currency}` : "—"}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {/* Пока эквайринга нет, строка про цену — не отговорка, а
              единственный честный ответ: цену назначает владелец. */}
          <p className="mt-3 text-[13px] text-muted font-light max-w-3xl">
            {billing ? t("plans.priceNote") : t("plans.noBilling")}
          </p>
        </section>

        <section className="mb-10">
          <h2 className="text-[18px] font-semibold mb-3">{t("mine.title")}</h2>
          {active ? (
            <div
              data-testid="analytics-active"
              className="rounded-lg border border-hairline bg-card p-6 max-w-2xl space-y-2 text-[14px]"
            >
              <p className="font-semibold">{t(`plans.name.${active.plan.key}`)}</p>
              <p className="text-muted font-light">
                {active.expiresAt
                  ? t("mine.until", { date: date(active.expiresAt) })
                  : t("mine.noEnd")}
              </p>
              <p className="num text-muted font-light">
                {t("mine.usage", {
                  used: num(used),
                  limit: num(active.limits.dailyRequests),
                })}
              </p>
              <p className="text-muted font-light">
                {t("mine.history", { count: active.limits.historyDays })}
              </p>
            </div>
          ) : pending ? (
            <div
              data-testid="analytics-pending"
              className="rounded-lg border border-hairline bg-card p-6 max-w-2xl text-[14px]"
            >
              <p className="font-semibold">{t("mine.pending")}</p>
              <p className="text-muted font-light mt-1">
                {t("mine.pendingPlan", {
                  plan: t(`plans.name.${pending.plan}`),
                  date: date(pending.requestedAt),
                })}
              </p>
            </div>
          ) : (
            <AnalyticsRequestForm
              plans={ANALYTICS_PLANS.map((plan) => plan.key)}
              planLabels={Object.fromEntries(
                ANALYTICS_PLANS.map((plan) => [plan.key, t(`plans.name.${plan.key}`)]),
              )}
              labels={{
                title: t("request.title"),
                intro: t("request.intro"),
                plan: t("request.plan"),
                note: t("request.note"),
                notePlaceholder: t("request.notePlaceholder"),
                submit: t("request.submit"),
                sending: t("request.sending"),
              }}
            />
          )}
        </section>

        <section className="max-w-3xl">
          <h2 className="text-[18px] font-semibold mb-3">{t("api.title")}</h2>
          <p className="text-muted text-[13px] font-light mb-3">{t("api.intro")}</p>
          <pre className="rounded-lg border border-hairline bg-card-alt p-4 text-[12px] overflow-x-auto">
            <code>{`curl -H "Authorization: Bearer pwt_u_…" \\
  "https://poolwatt.com/api/v1/analytics/energy?days=30"`}</code>
          </pre>
          <p className="mt-3 text-[13px] font-light">
            <Link href={`/${locale}/me/settings/api-tokens`} className="text-accent underline">
              {t("api.keys")}
            </Link>
          </p>
          <p className="mt-2 text-[13px] text-muted font-light">{t("api.scope")}</p>
          <p className="mt-4 text-[13px] font-light">
            <Link href={`/${locale}/energy-map`} className="text-accent underline">
              {t("api.freeMap")}
            </Link>
          </p>
        </section>
      </div>
    </main>
  );
}
