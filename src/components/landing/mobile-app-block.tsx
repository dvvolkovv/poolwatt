import Link from "next/link";
import { getTranslations } from "next-intl/server";

import { SectionHead } from "./section-head";

/**
 * Блок 5 ТЗ: «Мобильное приложение — карта станций, оплата, кошелёк PLWT».
 * Ссылка одна и ведёт на `/install`: там уже лежат обе сборки и инструкция,
 * второй страницы для этого заводить незачем.
 */
export async function MobileAppBlock({ locale }: { locale: string }) {
  const t = await getTranslations("home");
  const bullets = ["map", "pay", "wallet"] as const;

  return (
    <section id="mobile-app" className="py-12 md:py-20 scroll-mt-24">
      <SectionHead
        section="mobile-app"
        title={t("sections.mobile-app.title")}
        lead={t("sections.mobile-app.lead")}
      />

      <div className="grid gap-4 sm:grid-cols-3">
        {bullets.map((key) => (
          <div
            key={key}
            className="rounded-lg border border-hairline bg-card p-6 text-[14px] leading-[1.6] font-light text-muted-strong"
          >
            {t(`mobileApp.${key}`)}
          </div>
        ))}
      </div>

      <Link
        href={`/${locale}/install`}
        className="mt-6 inline-flex min-h-[48px] items-center justify-center gap-2 rounded-full bg-accent px-6 text-[13px] font-semibold uppercase tracking-[0.18em] text-accent-foreground glow-accent transition-all hover:brightness-110"
      >
        {t("mobileApp.cta")}
      </Link>
    </section>
  );
}
