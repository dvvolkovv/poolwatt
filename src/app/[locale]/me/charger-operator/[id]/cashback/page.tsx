// Графа кэшбэка в кабинете сети — сторона продавца в решении владельца
// 2026-12-19: «кэшбэк задаёт у себя в кабинете тот, кто продаёт свои услуги».
//
// На странице три вещи: что действует сейчас по каждой номенклатуре, форма
// новой версии и вся история — по ней видно, что и когда продавец обещал.
// Страница ничего не считает: ступени и раздел живут в `src/lib/loyalty/`.

import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { CASHBACK_NOMENCLATURE } from "@/lib/loyalty/nomenclature";
import { readActiveOffer, readOfferHistory } from "@/lib/loyalty/offer-service";
import { OfferForm } from "@/components/loyalty/offer-form";
import { saveCashbackOffer } from "./actions";

export const dynamic = "force-dynamic";

function day(at: Date | null): string {
  return at ? at.toISOString().slice(0, 16).replace("T", " ") : "—";
}

export default async function CashbackPage({
  params,
}: {
  params: Promise<{ locale: string; id: string }>;
}) {
  const { locale, id } = await params;
  setRequestLocale(locale);

  const session = await auth();
  if (!session?.user) {
    redirect(`/${locale}/login?callbackUrl=/${locale}/me/charger-operator/${id}/cashback`);
  }

  const operator = await prisma.chargerOperator.findUnique({
    where: { id },
    select: { id: true, displayName: true, claimedById: true },
  });
  if (!operator || operator.claimedById !== session.user.id) notFound();

  const t = await getTranslations("cashback");

  const active = await Promise.all(
    CASHBACK_NOMENCLATURE.map(async (code) => ({
      code,
      offer: await readActiveOffer({ operatorId: id }, code),
    })),
  );
  const history = await readOfferHistory({ operatorId: id });

  const names = Object.fromEntries(
    CASHBACK_NOMENCLATURE.map((code) => [code, t(`productName.${code}`)]),
  );

  const first = active.find((row) => row.offer !== null);

  return (
    <div className="max-w-4xl">
      <Link
        href={`/${locale}/me/charger-operator/${id}`}
        prefetch={false}
        className="text-[13px] text-muted underline hover:text-foreground"
      >
        ← {operator.displayName}
      </Link>

      <div className="mt-4 text-[11px] uppercase tracking-[0.18em] text-muted">{t("eyebrow")}</div>
      <h1 className="mt-1 text-[26px] font-semibold tracking-[-0.01em]">{t("title")}</h1>
      <p className="mt-2 max-w-2xl text-[14px] leading-relaxed text-muted">{t("lead")}</p>

      <h2 className="mt-8 text-[13px] uppercase tracking-[0.18em] text-muted">{t("activeNow")}</h2>
      <table className="mt-2 w-full text-[14px]">
        <thead className="text-[11px] uppercase tracking-[0.18em] text-muted">
          <tr>
            <th className="py-1.5 text-left">{t("nomenclature")}</th>
            <th className="py-1.5 text-left">{t("levels")}</th>
            <th className="py-1.5 text-left">{t("since")}</th>
          </tr>
        </thead>
        <tbody>
          {active.map(({ code, offer }) => (
            <tr key={code} className="border-t border-hairline">
              <td className="py-2">{names[code]}</td>
              <td className="num py-2">
                {offer
                  ? offer.levels
                      .map((l) => `${l.minVolumeKwh} ${t("kwh")} → ${l.ratePct} %`)
                      .join(" · ")
                  : t("notSet")}
              </td>
              <td className="num py-2">{offer ? day(offer.activeFrom) : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <h2 className="mt-8 text-[13px] uppercase tracking-[0.18em] text-muted">{t("newVersion")}</h2>
      <OfferForm
        nomenclatures={CASHBACK_NOMENCLATURE}
        initialNomenclature={first?.code ?? CASHBACK_NOMENCLATURE[0]}
        initialLevels={
          first?.offer
            ? first.offer.levels.map((l) => ({
                minVolumeKwh: String(l.minVolumeKwh),
                ratePct: String(l.ratePct),
              }))
            : []
        }
        labels={{
          nomenclature: t("nomenclature"),
          nomenclatureNames: names,
          levels: t("levels"),
          fromVolume: t("fromVolume"),
          ratePct: t("ratePct"),
          addLevel: t("addLevel"),
          removeLevel: t("removeLevel"),
          note: t("note"),
          submit: t("submit"),
          versioned: t("versioned"),
          saved: t("saved"),
        }}
        action={saveCashbackOffer.bind(null, id)}
      />

      <h2 className="mt-10 text-[13px] uppercase tracking-[0.18em] text-muted">{t("history")}</h2>
      {history.length === 0 ? (
        <p className="mt-2 text-[14px] text-muted">{t("noHistory")}</p>
      ) : (
        <table className="mt-2 w-full text-[14px]">
          <thead className="text-[11px] uppercase tracking-[0.18em] text-muted">
            <tr>
              <th className="py-1.5 text-left">{t("nomenclature")}</th>
              <th className="py-1.5 text-left">{t("levels")}</th>
              <th className="py-1.5 text-left">{t("since")}</th>
              <th className="py-1.5 text-left">{t("until")}</th>
            </tr>
          </thead>
          <tbody>
            {history.map((offer) => (
              <tr key={offer.id} className="border-t border-hairline">
                <td className="py-2">{names[offer.nomenclature] ?? offer.nomenclature}</td>
                <td className="num py-2">
                  {offer.levels.map((l) => `${l.minVolumeKwh} → ${l.ratePct} %`).join(" · ")}
                </td>
                <td className="num py-2">{day(offer.activeFrom)}</td>
                <td className="num py-2">{offer.activeTo ? day(offer.activeTo) : t("now")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
