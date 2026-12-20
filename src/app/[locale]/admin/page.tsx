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
import { healthLine, readGatewayHealth } from "@/lib/emsp/gateway-health";
import { PRIMARY_HUB_ID } from "@/lib/emsp/hubs";

export const dynamic = "force-dynamic";

export default async function AdminOverviewPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);

  const t = await getTranslations("adminOverview");
  const tEmsp = await getTranslations("adminEmsp");
  const [queues, gateway] = await Promise.all([
    readAdminQueues(),
    // Строка состояния шлюза eMSP — задача 1.2.6: «строка состояния в
    // диспетчерской». Очередью она не притворяется: у шлюза нет работы,
    // ждущей решения, у него есть состояние.
    readGatewayHealth(PRIMARY_HUB_ID, new Date()),
  ]);
  const gatewayAttention =
    gateway.failures.state === "attention" ||
    !gateway.stale.ok ||
    gateway.stuck.overDay > 0 ||
    gateway.commands.unanswered.length > 0 ||
    gateway.commands.refused.length > 0;

  return (
    <div>
      <h1 className="text-[22px] font-semibold">{t("title")}</h1>
      <p className="mb-6 mt-1 max-w-[90ch] text-[13px] text-muted">
        {t("intro")}
      </p>

      <Link
        href={`/${locale}/admin/emsp`}
        prefetch={false}
        data-testid="admin-gateway-line"
        className="mb-6 block rounded-lg border border-hairline px-4 py-3 text-[13px] transition-colors hover:border-[color:var(--tile-line-strong)]"
      >
        <span className="text-muted">{tEmsp("title")}: </span>
        <span className={gatewayAttention ? "text-amber-400" : ""}>
          {healthLine(gateway, {
            gateClosed: tEmsp("line.gateClosed"),
            idle: tEmsp("line.idle"),
            failures: (share, module) =>
              module
                ? tEmsp("line.failuresWorst", { share, module })
                : tEmsp("line.failures", { share }),
            stale: (list) => tEmsp("line.stale", { list }),
            never: (list) => tEmsp("line.never", { list }),
            stuckDay: (count) => tEmsp("line.stuckDay", { count }),
            stuckTwoDays: (count) => tEmsp("line.stuckTwoDays", { count }),
            unanswered: (count) => tEmsp("line.unanswered", { count }),
            refused: (count) => tEmsp("line.refused", { count }),
            ok: tEmsp("line.ok"),
          })}
        </span>
      </Link>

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
