import { getTranslations, getLocale } from "next-intl/server";
import Link from "next/link";

import { readEnergyMap } from "@/lib/landing/energy-map";

import { SectionHead } from "./section-head";

/**
 * Блок 3 ТЗ: «Карта энергии. Где энергия производится, накапливается, где
 * профицит». Срез по торговым зонам за сутки — живой, из базы.
 *
 * Пустой список — не ошибка и не повод прятать блок: объектов в сети пока нет,
 * и страница говорит об этом прямо. Нарисовать карту с выдуманными зонами
 * правило 5 не допускает.
 */
export async function EnergyMapBlock() {
  const t = await getTranslations("home");
  const locale = await getLocale();
  const rows = await readEnergyMap();
  const maxSurplus = Math.max(1, ...rows.map((r) => r.surplusKwh));

  const kwh = (value: number) =>
    value.toLocaleString("en-US", { maximumFractionDigits: 0 });

  return (
    <section id="energy-map" className="py-12 md:py-20 scroll-mt-24">
      <SectionHead
        section="energy-map"
        title={t("sections.energy-map.title")}
        lead={t("sections.energy-map.lead")}
      />

      {rows.length === 0 ? (
        <p className="max-w-2xl rounded-lg border border-hairline bg-card p-6 text-muted text-[15px] leading-[1.6] font-light">
          {t("energyMap.empty")}
        </p>
      ) : (
        <div className="rounded-lg border border-hairline bg-card overflow-hidden">
          <table className="w-full text-left">
            <thead>
              <tr className="border-b border-hairline text-[11px] uppercase tracking-[0.18em] text-muted">
                <th className="px-4 py-3 font-medium">
                  {t("energyMap.columns.zone")}
                </th>
                <th className="px-4 py-3 font-medium text-right">
                  {t("energyMap.columns.produced")}
                </th>
                <th className="px-4 py-3 font-medium text-right">
                  {t("energyMap.columns.stored")}
                </th>
                <th className="px-4 py-3 font-medium">
                  {t("energyMap.columns.surplus")}
                </th>
                <th className="px-4 py-3 font-medium text-right">
                  {t("energyMap.columns.price")}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr
                  key={row.zoneId}
                  className="border-b border-hairline last:border-0"
                >
                  <td className="px-4 py-4">
                    <div className="num font-semibold">{row.code}</div>
                    <div className="text-[12px] text-muted">
                      {row.name} · {row.country} ·{" "}
                      {t("energyMap.assets", { count: row.assetCount })}
                    </div>
                  </td>
                  <td className="num px-4 py-4 text-right whitespace-nowrap">
                    {kwh(row.producedKwh)}
                  </td>
                  <td className="num px-4 py-4 text-right whitespace-nowrap">
                    {kwh(row.storedKwh)}
                    <div className="text-[12px] text-muted">
                      {t("energyMap.storageOf", {
                        capacity: kwh(row.storageCapacityKwh),
                      })}
                    </div>
                  </td>
                  <td className="px-4 py-4 min-w-[140px]">
                    <div className="num text-[15px] font-semibold text-up">
                      {kwh(row.surplusKwh)}
                    </div>
                    {/* Полоса — тот же ряд чисел, прочитанный глазом: это и
                        есть «где профицит» на одном взгляде. */}
                    <div
                      className="mt-2 h-1.5 rounded-full bg-card-alt overflow-hidden"
                      aria-hidden
                    >
                      <div
                        className="h-full bg-up"
                        style={{
                          width: `${Math.round((row.surplusKwh / maxSurplus) * 100)}%`,
                        }}
                      />
                    </div>
                  </td>
                  <td className="num px-4 py-4 text-right whitespace-nowrap">
                    {row.price === null
                      ? "—"
                      : `${row.price.toFixed(4)} ${row.currency}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <p className="mt-4 text-[13px] text-muted font-light max-w-2xl">
        {t("energyMap.note")}{" "}
        {/* Часть 5-б: регионы, часы суток и выгрузка живут на своей
            странице — на первом экране такой таблице не место. */}
        <Link href={`/${locale}/energy-map`} className="text-accent underline">
          {t("energyMap.more")}
        </Link>
      </p>
    </section>
  );
}
