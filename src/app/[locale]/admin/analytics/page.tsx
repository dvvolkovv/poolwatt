// Заявки и подписки на аналитику — этап 5, часть «в» единого ТЗ.
//
// Пока нет эквайринга, доступ выдаёт оператор: заявка приходит сюда, решение
// пишется в журнал администраторов в той же транзакции.

import { getTranslations, setRequestLocale } from "next-intl/server";

import { AnalyticsQueue } from "@/components/admin/analytics-queue";
import { readSubscriptionQueue } from "@/lib/analytics/subscription-service";

export const dynamic = "force-dynamic";

export default async function AdminAnalyticsPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);

  const t = await getTranslations("adminAnalytics");
  const tPlan = await getTranslations("analytics.plans.name");
  const rows = await readSubscriptionQueue();

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-[24px] font-bold tracking-[-0.02em]">{t("title")}</h1>
        <p className="text-muted text-[14px] font-light mt-1 max-w-3xl">{t("lead")}</p>
      </header>

      <AnalyticsQueue
        rows={rows.map((row) => ({
          id: row.id,
          username: row.username,
          plan: row.plan,
          planLabel: tPlan(row.plan as "explorer" | "pro" | "enterprise"),
          status: row.status,
          statusLabel: t(`status.${row.status}`),
          note: row.note,
          requestedAt: row.requestedAt.toISOString().slice(0, 10),
          expiresAt: row.expiresAt?.toISOString().slice(0, 10) ?? null,
        }))}
        labels={{
          empty: t("empty"),
          user: t("columns.user"),
          plan: t("columns.plan"),
          status: t("columns.status"),
          requested: t("columns.requested"),
          until: t("columns.until"),
          days: t("columns.days"),
          note: t("columns.note"),
          approve: t("approve"),
          reject: t("reject"),
          working: t("working"),
        }}
      />
    </div>
  );
}
