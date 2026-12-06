// Оглавление панели оператора — ТЗ §9 «Панель оператора».
//
// До 2026-12-06 этого адреса не было: боковое меню админки существовало, а
// `/admin` отдавал 404, и попасть в панель можно было только зная адрес
// конкретной очереди. Владелец: «я не понимаю, где у нас админка».
//
// Страница ничего не решает сама — она показывает, где стоит работа: у
// очереди печатается столько, сколько ждёт решения, и ссылка несёт тот же
// отбор, по которому посчитано (см. `lib/admin/overview.ts`).

import { getTranslations, setRequestLocale } from "next-intl/server";
import Link from "next/link";
import {
  ADMIN_SECTIONS,
  readAdminQueues,
  sectionHref,
} from "@/lib/admin/overview";

export const dynamic = "force-dynamic";

export default async function AdminOverviewPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);

  const t = await getTranslations("adminOverview");
  const queues = await readAdminQueues();

  return (
    <div>
      <h1 className="text-[22px] font-semibold">{t("title")}</h1>
      <p className="mb-6 mt-1 max-w-[90ch] text-[13px] text-muted">
        {t("intro")}
      </p>

      <div
        className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3"
        data-testid="admin-sections"
      >
        {ADMIN_SECTIONS.map((section) => {
          const count = section.queue ? queues[section.queue] : null;
          return (
            <Link
              key={section.key}
              href={sectionHref(locale, section)}
              prefetch={false}
              data-testid={`admin-section-${section.key}`}
              className="rounded-lg border border-hairline p-4 transition-colors hover:border-[color:var(--tile-line-strong)]"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-[15px] font-semibold">
                    <span className="mr-2" aria-hidden>
                      {section.icon}
                    </span>
                    {t(`section.${section.key}.title`)}
                  </div>
                  <p className="mt-1 text-[13px] text-muted">
                    {t(`section.${section.key}.hint`)}
                  </p>
                </div>
                {count !== null && count > 0 && (
                  <span
                    data-testid={`admin-queue-${section.key}`}
                    className="num shrink-0 rounded-md border border-[color:var(--tile-line-strong)] px-2 py-1 text-[16px] font-semibold leading-none text-[color:var(--tile-line-strong)]"
                  >
                    {count}
                  </span>
                )}
              </div>
              {count !== null && (
                <div className="mt-3 text-[11px] uppercase tracking-[0.14em] text-muted">
                  {count > 0 ? t("waiting") : t("empty")}
                </div>
              )}
            </Link>
          );
        })}
      </div>
    </div>
  );
}
