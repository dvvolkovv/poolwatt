import Link from "next/link";
import { getTranslations } from "next-intl/server";

import {
  LANDING_AUDIENCES,
  audienceHref,
} from "@/lib/landing/audiences";

import { SectionHead } from "./section-head";

/**
 * Блок 4 ТЗ: «Разделы для участников — у каждого своя выгода и кнопка входа».
 * Карточки читают список `LANDING_AUDIENCES`, а сторож этого списка проверяет,
 * что каждая кнопка ведёт на существующую страницу.
 */
export async function ParticipantsBlock({ locale }: { locale: string }) {
  const t = await getTranslations("home");

  return (
    <section id="participants" className="py-12 md:py-20 scroll-mt-24">
      <SectionHead
        section="participants"
        title={t("sections.participants.title")}
        lead={t("sections.participants.lead")}
      />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {LANDING_AUDIENCES.map((a) => (
          <article
            key={a.key}
            className="flex flex-col rounded-lg border border-hairline bg-card p-6"
          >
            <h3 className="text-[18px] md:text-[20px] font-semibold tracking-[-0.02em]">
              {t(`audiences.${a.key}.title`)}
            </h3>
            {a.gate === "awaitingPartner" && (
              <span className="num mt-2 self-start rounded-full border border-hairline px-3 py-1 text-[10px] uppercase tracking-[0.18em] text-muted">
                {t("audienceAwaiting")}
              </span>
            )}
            <p className="text-muted mt-3 flex-1 text-[14px] leading-[1.6] font-light">
              {t(`audiences.${a.key}.benefit`)}
            </p>
            <Link
              href={audienceHref(locale, a.href)}
              prefetch={false}
              className="mt-5 inline-flex min-h-[44px] items-center justify-center rounded-full border border-hairline px-5 text-[12px] font-semibold uppercase tracking-[0.14em] text-muted-strong transition-all hover:border-accent/60 hover:text-foreground"
            >
              {t(`audiences.${a.key}.cta`)}
            </Link>
          </article>
        ))}
      </div>
    </section>
  );
}
