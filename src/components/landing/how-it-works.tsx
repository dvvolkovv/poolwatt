import { getTranslations } from "next-intl/server";

import { SectionHead } from "./section-head";

/**
 * Блок 2 ТЗ: «Схема: производители энергии и станции → биржа и диспетчер
 * Poolwatt → потребители, зарядка, сети; токен PLWT = 1 кВт·ч».
 *
 * Схема нарисована разметкой, а не картинкой: стрелки — символы, столбцы —
 * сетка. Тогда она читается с экрана чтения, переводится вместе со строками и
 * не требует отдельной версии под тёмную тему.
 */
export async function HowItWorks() {
  const t = await getTranslations("home");

  const steps = ["left", "middle", "right"] as const;

  return (
    <section id="how-it-works" className="py-12 md:py-20 scroll-mt-24">
      <SectionHead
        section="how-it-works"
        title={t("sections.how-it-works.title")}
        lead={t("sections.how-it-works.lead")}
      />

      <ol className="grid gap-4 lg:grid-cols-3 list-none">
        {steps.map((step, i) => (
          <li
            key={step}
            className="relative rounded-lg border border-hairline bg-card p-6"
          >
            <div className="num text-[11px] uppercase tracking-[0.3em] text-accent mb-3">
              {i + 1}
            </div>
            <h3 className="text-[19px] md:text-[21px] font-semibold tracking-[-0.02em]">
              {t(`howItWorks.${step}.title`)}
            </h3>
            <p className="text-muted mt-3 text-[14px] md:text-[15px] leading-[1.6] font-light">
              {t(`howItWorks.${step}.text`)}
            </p>
            {i < steps.length - 1 && (
              <span
                aria-hidden
                className="hidden lg:block absolute top-1/2 -right-3 text-accent text-[20px] leading-none"
              >
                →
              </span>
            )}
          </li>
        ))}
      </ol>

      <p className="num mt-6 inline-flex items-center gap-2 rounded-full border border-accent/50 px-5 py-2 text-[13px] uppercase tracking-[0.18em] text-accent">
        <span aria-hidden>⚡</span>
        {t("howItWorks.token")}
      </p>
    </section>
  );
}
