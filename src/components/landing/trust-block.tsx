import { getTranslations } from "next-intl/server";

import { readTrustNumbers } from "@/lib/landing/trust";

import { SectionHead } from "./section-head";

/**
 * Блок 6 ТЗ: «Цифры и доверие — станции, страны, кВт·ч, смарт-контракты,
 * резервный капитал». Четыре первых считаются по базе. Двух последних нет
 * вовсе, и вместо нуля с подписью «смарт-контрактов» здесь стоит абзац о том,
 * чего ещё нет: цифра, выдающая отсутствие за достижение, — это обман.
 */
export async function TrustBlock() {
  const t = await getTranslations("home");
  const numbers = await readTrustNumbers();

  const cells: { label: string; value: string }[] = [
    { label: t("trust.points"), value: String(numbers.points) },
    { label: t("trust.countries"), value: String(numbers.countries) },
    {
      label: t("trust.minted"),
      value: numbers.mintedKwh.toLocaleString("en-US", {
        maximumFractionDigits: 0,
      }),
    },
    { label: t("trust.approved"), value: String(numbers.approvedCompanies) },
  ];

  return (
    <section id="trust" className="py-12 md:py-20 scroll-mt-24">
      <SectionHead
        section="trust"
        title={t("sections.trust.title")}
        lead={t("sections.trust.lead")}
      />

      <dl className="grid gap-4 grid-cols-2 lg:grid-cols-4">
        {cells.map((cell) => (
          <div
            key={cell.label}
            className="rounded-lg border border-hairline bg-card p-6"
          >
            <dt className="text-[11px] uppercase tracking-[0.18em] text-muted">
              {cell.label}
            </dt>
            <dd className="num mt-3 text-[32px] md:text-[40px] font-black tracking-[-0.03em]">
              {cell.value}
            </dd>
          </div>
        ))}
      </dl>

      <p className="mt-5 max-w-3xl text-[13px] leading-[1.6] text-muted font-light">
        {t("trust.missing")}
      </p>
    </section>
  );
}
