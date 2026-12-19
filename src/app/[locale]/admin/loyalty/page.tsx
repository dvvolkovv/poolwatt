// Админка программы лояльности (решение владельца 2026-12-19) — вторая сторона
// настройки: уровни обслуживания клиента и доля кэшбэка, которую клиент на
// этом уровне получает.
//
// Рядом — список действующих ставок продавцов: что программа получает и от
// кого. Это единственное место, где обе стороны видны вместе, и оно нужно
// именно для того, чтобы ставить тарифы, зная, из чего их платить.

import { getTranslations, setRequestLocale } from "next-intl/server";
import { readActiveOffers } from "@/lib/loyalty/offer-service";
import { readTiers } from "@/lib/loyalty/tier-service";
import { CASHBACK_NOMENCLATURE } from "@/lib/loyalty/nomenclature";
import { AssignTierForm, TierForm } from "@/components/loyalty/tier-forms";

export const dynamic = "force-dynamic";

function day(at: Date): string {
  return at.toISOString().slice(0, 16).replace("T", " ");
}

export default async function LoyaltyAdminPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);

  const t = await getTranslations("adminLoyalty");
  const tCashback = await getTranslations("cashback");

  const [tiers, offers] = await Promise.all([readTiers(), readActiveOffers()]);

  const productNames = Object.fromEntries(
    CASHBACK_NOMENCLATURE.map((code) => [code, tCashback(`productName.${code}`)]),
  );

  const tierLabels = {
    name: t("field.name"),
    rank: t("field.rank"),
    clientSharePct: t("field.clientSharePct"),
    programKeeps: t("field.programKeeps"),
    isDefault: t("field.isDefault"),
    active: t("field.active"),
    note: t("field.note"),
    save: t("action.save"),
    saved: t("action.saved"),
  };

  return (
    <div className="max-w-5xl">
      <div className="text-[11px] uppercase tracking-[0.18em] text-muted">{t("eyebrow")}</div>
      <h1 className="mt-1 text-[26px] font-semibold tracking-[-0.01em]">{t("title")}</h1>
      <p className="mt-2 max-w-2xl text-[14px] leading-relaxed text-muted">{t("lead")}</p>

      <h2 className="mt-8 text-[13px] uppercase tracking-[0.18em] text-muted">{t("tiers")}</h2>
      {tiers.length === 0 ? (
        <p className="mt-2 text-[14px] text-muted">{t("noTiers")}</p>
      ) : (
        <table className="mt-2 w-full text-[14px]">
          <thead className="text-[11px] uppercase tracking-[0.18em] text-muted">
            <tr>
              <th className="py-1.5 text-left">{t("field.name")}</th>
              <th className="py-1.5 text-left">{t("field.rank")}</th>
              <th className="py-1.5 text-left">{t("field.clientSharePct")}</th>
              <th className="py-1.5 text-left">{t("field.programKeeps")}</th>
              <th className="py-1.5 text-left">{t("members")}</th>
              <th className="py-1.5 text-left">{t("field.isDefault")}</th>
            </tr>
          </thead>
          <tbody>
            {tiers.map((tier) => (
              <tr key={tier.id} className="border-t border-hairline">
                <td className="py-2">
                  {tier.name}
                  {!tier.active && <span className="ml-2 text-[12px] text-muted">({t("off")})</span>}
                </td>
                <td className="num py-2">{tier.rank}</td>
                <td className="num py-2">{tier.clientSharePct} %</td>
                <td className="num py-2">{100 - tier.clientSharePct} %</td>
                <td className="num py-2">{tier.members}</td>
                <td className="py-2">{tier.isDefault ? t("yes") : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <h2 className="mt-8 text-[13px] uppercase tracking-[0.18em] text-muted">{t("newTier")}</h2>
      <div className="mt-2">
        <TierForm labels={tierLabels} />
      </div>

      <h2 className="mt-10 text-[13px] uppercase tracking-[0.18em] text-muted">{t("assign")}</h2>
      <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-muted">{t("assignLead")}</p>
      <div className="mt-2">
        <AssignTierForm
          tiers={tiers.filter((tier) => tier.active)}
          labels={{
            username: t("field.username"),
            tier: t("field.tier"),
            reason: t("field.reason"),
            assign: t("action.assign"),
            assigned: t("action.assigned"),
          }}
        />
      </div>

      <h2 className="mt-10 text-[13px] uppercase tracking-[0.18em] text-muted">{t("incoming")}</h2>
      <p className="mt-1 max-w-2xl text-[13px] leading-relaxed text-muted">{t("incomingLead")}</p>
      {offers.length === 0 ? (
        <p className="mt-2 text-[14px] text-muted" data-testid="loyalty-no-offers">
          {t("noOffers")}
        </p>
      ) : (
        <table className="mt-2 w-full text-[14px]">
          <thead className="text-[11px] uppercase tracking-[0.18em] text-muted">
            <tr>
              <th className="py-1.5 text-left">{t("seller")}</th>
              <th className="py-1.5 text-left">{tCashback("nomenclature")}</th>
              <th className="py-1.5 text-left">{tCashback("levels")}</th>
              <th className="py-1.5 text-left">{tCashback("since")}</th>
            </tr>
          </thead>
          <tbody>
            {offers.map((offer) => (
              <tr key={offer.id} className="border-t border-hairline">
                <td className="py-2">{offer.sellerName}</td>
                <td className="py-2">{productNames[offer.nomenclature] ?? offer.nomenclature}</td>
                <td className="num py-2">
                  {offer.levels.map((l) => `${l.minVolumeKwh} → ${l.ratePct} %`).join(" · ")}
                </td>
                <td className="num py-2">{day(offer.activeFrom)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
