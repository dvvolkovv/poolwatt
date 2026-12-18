// Кабинет домохозяйства — этап 2 единого ТЗ.
//
// Дом — такой же участник, как станция и производитель: регистрация, карточка,
// объекты на мониторинге, излишки на бирже. Путь проверки у него общий с
// остальными — заявка на листинг, решение оператора, — потому что выдавать
// проверку самим себе нельзя.
//
// Чего здесь нет намеренно: финансирования установки и очереди на монтаж. Они
// идут через смарт-контракт эскроу, которого нет (этап 4).

import { getTranslations, setRequestLocale } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";

import {
  AddHouseholdAssetForm,
  RegisterHouseholdForm,
} from "@/components/household/household-forms";
import { auth } from "@/lib/auth";
import { readHousehold } from "@/lib/household/household-service";
import { readStorageReport } from "@/lib/storage/report-service";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export default async function HouseholdPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);

  const session = await auth();
  if (!session?.user) redirect(`/${locale}/login?callbackUrl=/${locale}/me/household`);

  const t = await getTranslations("household");
  const tKind = await getTranslations("cabinet.listing.assets.kind");

  const [house, zones] = await Promise.all([
    readHousehold(session.user.id),
    prisma.gridZone.findMany({
      orderBy: { code: "asc" },
      select: { id: true, code: true, name: true, country: true },
    }),
  ]);

  const kindNames = {
    SOLAR: tKind("SOLAR"),
    STORAGE: tKind("STORAGE"),
    HOUSEHOLD: tKind("HOUSEHOLD"),
  };

  if (!house) {
    return (
      <div>
        <Link
          href={`/${locale}/me`}
          prefetch={false}
          className="text-[13px] text-muted underline hover:text-foreground"
        >
          ← {t("back")}
        </Link>
        <h1 className="mb-2 mt-3 text-[28px] font-bold">{t("title")}</h1>
        <p className="mb-8 max-w-[70ch] text-sm text-muted">{t("intro")}</p>
        <RegisterHouseholdForm
          zones={zones}
          labels={{
            title: t("register.title"),
            intro: t("register.intro"),
            label: t("register.label"),
            labelHint: t("register.labelHint"),
            country: t("register.country"),
            address: t("register.address"),
            latitude: t("register.latitude"),
            longitude: t("register.longitude"),
            zone: t("register.zone"),
            submit: t("register.submit"),
            saving: t("register.saving"),
          }}
        />
      </div>
    );
  }

  const stamp = (date: Date | null) =>
    date ? date.toISOString().slice(0, 16).replace("T", " ") : "—";

  // Этап 4 единого ТЗ и просьба владельца 18.12: дом видит, сколько у него
  // запасов и что они принесли, не заходя в пульт каждого объекта.
  const storageReports = await Promise.all(
    house.assets
      .filter((asset) => (asset.storageKwh ?? 0) > 0)
      .map((asset) => readStorageReport(asset.id)),
  );

  return (
    <div>
      <Link
        href={`/${locale}/me`}
        prefetch={false}
        className="text-[13px] text-muted underline hover:text-foreground"
      >
        ← {t("back")}
      </Link>

      <h1 className="mb-1 mt-3 text-[28px] font-bold">{house.label}</h1>
      <p className="mb-6 text-sm text-muted">
        {house.address} · {house.zoneCode}
      </p>

      <section className="mb-10 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Figure label={t("totals.today")} value={house.totals.todayKwh.toFixed(3)} unit="kWh" />
        <Figure label={t("totals.month")} value={house.totals.monthKwh.toFixed(3)} unit="kWh" />
        <Figure label={t("totals.stored")} value={house.totals.storedKwh.toFixed(3)} unit="kWh" />
        <Figure
          label={t("totals.split")}
          value={`${house.totals.toMarketPct}/${house.totals.toStoragePct}/${house.totals.toSelfPct}`}
          unit="%"
        />
      </section>

      <section className="mb-10">
        <h2 className="mb-2 text-[16px] font-semibold">{t("verification.title")}</h2>
        <p className="mb-3 max-w-[70ch] text-[13px] text-muted">
          {t(`verification.${house.verification}`)}
        </p>
        {house.verification !== "APPROVED" && (
          <Link
            href={`/${locale}/me/listing/${house.companyId}`}
            prefetch={false}
            className="text-[13px] text-accent underline"
          >
            {t("verification.open")}
          </Link>
        )}
      </section>

      <section className="mb-10">
        <h2 className="mb-3 text-[16px] font-semibold">{t("assets.title")}</h2>
        {house.assets.length === 0 ? (
          <p className="mb-4 text-[13px] text-muted">{t("assets.empty")}</p>
        ) : (
          <div className="mb-6 overflow-x-auto">
            <table className="w-full min-w-[44rem] text-[13px]" data-testid="household-assets">
              <thead>
                <tr className="border-b border-hairline text-left text-[11px] uppercase tracking-[0.14em] text-muted">
                  <th className="py-2 pr-4">{t("assets.name")}</th>
                  <th className="py-2 pr-4">{t("assets.capacity")}</th>
                  <th className="py-2 pr-4">{t("assets.today")}</th>
                  <th className="py-2 pr-4">{t("assets.stored")}</th>
                  <th className="py-2 pr-4">{t("assets.lastReading")}</th>
                  <th className="py-2">{t("assets.status")}</th>
                </tr>
              </thead>
              <tbody>
                {house.assets.map((asset) => (
                  <tr key={asset.id} className="border-b border-hairline align-top">
                    <td className="py-2 pr-4">
                      <Link
                        href={`/${locale}/me/listing/${house.companyId}/assets/${asset.id}`}
                        prefetch={false}
                        className="underline hover:text-accent"
                      >
                        {asset.name}
                      </Link>
                      <div className="text-[11px] text-muted">
                        {kindNames[asset.kind as keyof typeof kindNames] ?? asset.kind}
                      </div>
                    </td>
                    <td className="num py-2 pr-4">
                      {asset.capacityKw.toFixed(2)} kW
                      {asset.storageKwh != null && (
                        <div className="text-[11px] text-muted">
                          {asset.storageKwh.toFixed(2)} kWh
                        </div>
                      )}
                    </td>
                    <td className="num py-2 pr-4">{asset.todayKwh.toFixed(3)}</td>
                    <td className="num py-2 pr-4">{asset.storedKwh.toFixed(3)}</td>
                    <td className="num py-2 pr-4 text-muted">{stamp(asset.lastReadingAt)}</td>
                    <td className="py-2">
                      {asset.status}
                      {!asset.hasKey && (
                        <div className="text-[11px] text-amber-400">{t("assets.noKey")}</div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <AddHouseholdAssetForm
          labels={{
            title: t("assets.add"),
            kind: t("assets.kind"),
            name: t("assets.name"),
            capacityKw: t("assets.capacityKw"),
            storageKwh: t("assets.storageKwh"),
            submit: t("assets.submit"),
            saving: t("assets.saving"),
            kindNames,
          }}
        />
      </section>

      {storageReports.length > 0 && (
        <section className="mb-10">
          <h2 className="mb-2 text-[16px] font-semibold">{t("storage.title")}</h2>
          <p className="mb-3 max-w-[70ch] text-[13px] text-muted">{t("storage.help")}</p>
          <div className="overflow-x-auto">
            <table
              className="w-full min-w-[40rem] text-[13px]"
              data-testid="household-storage"
            >
              <thead>
                <tr className="border-b border-hairline text-left text-[11px] uppercase tracking-[0.14em] text-muted">
                  <th className="py-2 pr-4">{t("assets.name")}</th>
                  <th className="py-2 pr-4">{t("storage.stored")}</th>
                  <th className="py-2 pr-4">{t("storage.released")}</th>
                  <th className="py-2 pr-4">{t("storage.revenue")}</th>
                  <th className="py-2 pr-4">{t("storage.expected")}</th>
                  <th className="py-2">{t("storage.rule")}</th>
                </tr>
              </thead>
              <tbody>
                {storageReports.map((report) => (
                  <tr key={report.assetId} className="border-b border-hairline">
                    <td className="py-2 pr-4">{report.name}</td>
                    <td className="num py-2 pr-4">
                      {report.storedKwh.toFixed(3)}
                      <span className="ml-1 text-[11px] text-muted">{report.socPct}%</span>
                    </td>
                    <td className="num py-2 pr-4">{report.releasedKwh.toFixed(3)}</td>
                    <td className="num py-2 pr-4">
                      {report.revenueNet.toFixed(2)} {report.currency}
                    </td>
                    <td className="num py-2 pr-4">
                      {report.plan.expectedProfit.toFixed(2)} {report.currency}
                    </td>
                    <td className="py-2">
                      <Link
                        href={`/${locale}/me/listing/${house.companyId}/assets/${report.assetId}`}
                        prefetch={false}
                        className="underline hover:text-accent"
                      >
                        {report.planOn ? t("storage.on") : t("storage.off")}
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="mb-10">
        <h2 className="mb-2 text-[16px] font-semibold">{t("surplus.title")}</h2>
        <p className="mb-3 max-w-[70ch] text-[13px] text-muted">{t("surplus.help")}</p>
        <div className="flex flex-wrap gap-4 text-[13px]">
          <Link href={`/${locale}/exchange`} prefetch={false} className="text-accent underline">
            {t("surplus.exchange")}
          </Link>
          <Link href={`/${locale}/me/wallet`} prefetch={false} className="text-accent underline">
            {t("surplus.wallet")}
          </Link>
        </div>
      </section>
    </div>
  );
}

function Figure({
  label,
  value,
  unit,
}: {
  label: string;
  value: string;
  unit: string;
}) {
  return (
    <div className="rounded border border-hairline p-3">
      <div className="text-[11px] uppercase tracking-[0.14em] text-muted">{label}</div>
      <div className="num mt-1 text-[16px]">
        {value}
        <span className="ml-1 text-[12px] text-muted">{unit}</span>
      </div>
    </div>
  );
}
