// Этап 5 единого ТЗ, часть «б»: полная карта энергии — производство,
// накопление, потребление и профицит по регионам и часам.
//
// Отдельная страница, а не блок лендинга: такой таблице не место на первом
// экране, а инвестору и дата-центру нужна именно она. Открыта всем — это
// витрина сети; тарифы и ключи продукта аналитики идут частью 5-в.

import { getTranslations, setRequestLocale } from "next-intl/server";
import Link from "next/link";

import {
  MIN_ASSETS_FOR_HOURLY,
  PERIODS,
  periodFrom,
  readEnergyAnalytics,
  type EnergyFlow,
} from "@/lib/landing/energy-analytics";
import { SUPPORTED_LOCALES } from "@/lib/locales";

// Кэша у страницы нет намеренно: период приходит адресом (`?period=`), а
// страница с `searchParams` в Next рисуется на каждый запрос — `revalidate`
// здесь был бы надписью, которая ничего не делает. Запросов пять, все
// совокупные.

const SITE = "https://poolwatt.com";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "energyMap" });
  return {
    title: t("seo.title"),
    description: t("seo.description"),
    alternates: {
      canonical: `${SITE}/${locale}/energy-map`,
      languages: Object.fromEntries(
        SUPPORTED_LOCALES.map((l) => [l, `${SITE}/${l}/energy-map`]),
      ),
    },
  };
}

export default async function EnergyMapPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ period?: string }>;
}) {
  const { locale } = await params;
  const { period: rawPeriod } = await searchParams;
  setRequestLocale(locale);

  const period = periodFrom(rawPeriod);
  const t = await getTranslations("energyMap");
  const map = await readEnergyAnalytics(period);

  const kwh = (value: number) =>
    value.toLocaleString("en-US", { maximumFractionDigits: 0 });
  const day = (value: number) =>
    (value / map.days).toLocaleString("en-US", { maximumFractionDigits: 0 });

  const maxSurplus = Math.max(1, ...map.hours.map((h) => h.surplusKwh));
  const empty = map.zones.length === 0;

  const columns: { key: keyof EnergyFlow; label: string }[] = [
    { key: "producedKwh", label: t("columns.produced") },
    { key: "consumedKwh", label: t("columns.consumed") },
    { key: "tradedKwh", label: t("columns.traded") },
    { key: "bankedKwh", label: t("columns.banked") },
    { key: "releasedKwh", label: t("columns.released") },
    { key: "surplusKwh", label: t("columns.surplus") },
  ];

  const head = "px-4 py-3 font-medium text-[11px] uppercase tracking-[0.18em] text-muted";
  const cell = "num px-4 py-3 text-right whitespace-nowrap";

  return (
    <main className="bg-bg min-h-[calc(100vh-4rem)]">
      <div className="max-w-[1400px] mx-auto px-4 md:px-12 xl:px-20 py-12 md:py-20">
        <header className="mb-8 max-w-3xl">
          <h1 className="text-[32px] md:text-[48px] font-bold tracking-[-0.02em]">
            {t("title")}
          </h1>
          <p className="text-muted mt-3 text-[15px] leading-[1.6] font-light">
            {t("lead")}
          </p>
        </header>

        <div className="flex flex-wrap items-center gap-2 mb-8">
          {PERIODS.map((value) => (
            <Link
              key={value}
              href={`/${locale}/energy-map?period=${value}`}
              className={`rounded-full border px-4 py-2 text-[13px] ${
                value === period
                  ? "border-accent text-accent"
                  : "border-hairline text-muted hover:text-fg"
              }`}
            >
              {t(`periods.${value}`)}
            </Link>
          ))}
          <a
            href={`/api/v1/energy-map?period=${period}&format=csv`}
            className="rounded-full border border-hairline px-4 py-2 text-[13px] text-muted hover:text-fg"
          >
            {t("download")}
          </a>
        </div>

        {empty ? (
          <p className="max-w-2xl rounded-lg border border-hairline bg-card p-6 text-muted text-[15px] leading-[1.6] font-light">
            {t("empty")}
          </p>
        ) : (
          <>
            <section className="mb-12">
              <h2 className="text-[20px] font-semibold mb-4">{t("countries")}</h2>
              <div className="rounded-lg border border-hairline bg-card overflow-x-auto">
                <table className="w-full text-left">
                  <thead>
                    <tr className="border-b border-hairline">
                      <th className={head}>{t("columns.country")}</th>
                      {columns.map((c) => (
                        <th key={c.key} className={`${head} text-right`}>
                          {c.label}
                        </th>
                      ))}
                      <th className={`${head} text-right`}>{t("columns.stored")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {map.countries.map((row) => (
                      <tr key={row.country} className="border-b border-hairline last:border-0">
                        <td className="px-4 py-3">
                          <span className="num font-semibold">{row.country}</span>
                          <span className="text-[12px] text-muted ml-2">
                            {t("zoneCount", { count: row.zoneCount })} ·{" "}
                            {t("assets", { count: row.assetCount })}
                          </span>
                        </td>
                        {columns.map((c) => (
                          <td key={c.key} className={cell}>
                            {kwh(row[c.key])}
                          </td>
                        ))}
                        <td className={cell}>
                          {kwh(row.storedKwh)}
                          <div className="text-[12px] text-muted">
                            {t("storageOf", { capacity: kwh(row.storageCapacityKwh) })}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="mb-12">
              <h2 className="text-[20px] font-semibold mb-4">{t("zones")}</h2>
              <div className="rounded-lg border border-hairline bg-card overflow-x-auto">
                <table className="w-full text-left">
                  <thead>
                    <tr className="border-b border-hairline">
                      <th className={head}>{t("columns.zone")}</th>
                      {columns.map((c) => (
                        <th key={c.key} className={`${head} text-right`}>
                          {c.label}
                        </th>
                      ))}
                      <th className={`${head} text-right`}>{t("columns.price")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {map.zones.map((row) => (
                      <tr key={row.zoneId} className="border-b border-hairline last:border-0">
                        <td className="px-4 py-3">
                          <div className="num font-semibold">{row.code}</div>
                          <div className="text-[12px] text-muted">
                            {row.name} · {row.country} ·{" "}
                            {t("assets", { count: row.assetCount })}
                            {row.hourlyVisible ? "" : ` · ${t("hiddenMark")}`}
                          </div>
                        </td>
                        {columns.map((c) => (
                          <td key={c.key} className={cell}>
                            {kwh(row[c.key])}
                          </td>
                        ))}
                        <td className={cell}>
                          {row.price === null ? "—" : `${row.price.toFixed(4)} ${row.currency}`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="mb-10">
              <h2 className="text-[20px] font-semibold mb-1">{t("hours")}</h2>
              <p className="text-muted text-[13px] font-light mb-4 max-w-2xl">
                {t("hoursLead")}
              </p>
              <div className="rounded-lg border border-hairline bg-card overflow-x-auto">
                <table className="w-full text-left">
                  <thead>
                    <tr className="border-b border-hairline">
                      <th className={head}>{t("columns.hour")}</th>
                      {columns.map((c) => (
                        <th key={c.key} className={`${head} text-right`}>
                          {c.label}
                        </th>
                      ))}
                      <th className={head}>{t("columns.surplusShare")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {map.hours.map((row) => (
                      <tr key={row.hour} className="border-b border-hairline last:border-0">
                        <td className="num px-4 py-3 whitespace-nowrap">
                          {String(row.hour).padStart(2, "0")}:00
                          <span className="text-[12px] text-muted ml-2">
                            {t("perDay", { value: day(row.producedKwh) })}
                          </span>
                        </td>
                        {columns.map((c) => (
                          <td key={c.key} className={cell}>
                            {kwh(row[c.key])}
                          </td>
                        ))}
                        <td className="px-4 py-3 min-w-[140px]">
                          {/* Полоса — тот же ряд чисел, прочитанный глазом:
                              это и есть ответ «когда в сети лишняя энергия». */}
                          <div className="h-1.5 rounded-full bg-card-alt overflow-hidden" aria-hidden>
                            <div
                              className="h-full bg-up"
                              style={{
                                width: `${Math.round((row.surplusKwh / maxSurplus) * 100)}%`,
                              }}
                            />
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </>
        )}

        <div className="max-w-3xl space-y-2 text-[13px] text-muted font-light">
          <p>{t("sources")}</p>
          {map.hiddenZones > 0 ? (
            <p>
              {t("hiddenZones", {
                count: map.hiddenZones,
                min: MIN_ASSETS_FOR_HOURLY,
              })}
            </p>
          ) : null}
          <p>{t("privacy", { min: MIN_ASSETS_FOR_HOURLY })}</p>
          <p>
            <Link href={`/${locale}`} className="text-accent underline">
              {t("backHome")}
            </Link>
          </p>
        </div>
      </div>
    </main>
  );
}
