import Link from "next/link";
import { getTranslations } from "next-intl/server";

import { SectionHead } from "./section-head";

/**
 * Блок 7 ТЗ: «Призывы к действию — скачать приложение, пройти листинг,
 * подключить станцию или генерацию, запросить аналитику». Четвёртый ведёт на
 * витрину подписки (этап 5 «в»): там тарифы, пределы и форма заявки. Без
 * входа страница отправляет на вход и возвращает обратно.
 */
export async function ActBlock({ locale }: { locale: string }) {
  const t = await getTranslations("home");

  const calls: { key: string; href: string; primary?: boolean }[] = [
    { key: "download", href: `/${locale}/install`, primary: true },
    { key: "listing", href: `/${locale}/me/listing` },
    { key: "connect", href: `/${locale}/me/build-requests/new` },
    { key: "analytics", href: `/${locale}/me/analytics` },
  ];

  return (
    <section id="act" className="py-12 md:py-24 scroll-mt-24">
      <SectionHead
        section="act"
        title={t("sections.act.title")}
        lead={t("sections.act.lead")}
      />

      <div className="flex flex-col sm:flex-row sm:flex-wrap gap-3">
        {calls.map((call) => (
          <Link
            key={call.key}
            href={call.href}
            prefetch={false}
            className={
              call.primary
                ? "inline-flex min-h-[48px] w-full sm:w-auto items-center justify-center rounded-full bg-accent px-6 text-[13px] font-semibold uppercase tracking-[0.18em] text-accent-foreground glow-accent transition-all hover:brightness-110"
                : "inline-flex min-h-[44px] w-full sm:w-auto items-center justify-center rounded-full border border-hairline px-5 text-center leading-tight text-[12px] font-semibold uppercase tracking-[0.14em] text-muted-strong transition-all hover:border-accent/60 hover:text-foreground"
            }
          >
            {t(`act.${call.key}`)}
          </Link>
        ))}
      </div>
    </section>
  );
}
