// Мои лоты — этап 4 единого ТЗ, сторона продавца.
//
// Здесь дом или сеть обещает объём из своих батарей на окно и видит, что из
// обещанного уже поставлено. Отдельной страницей, а не вкладкой пульта: лот
// обещает ёмкость всех хранилищ участника в зоне сразу, а пульт — про один
// объект.

import { getTranslations, setRequestLocale } from "next-intl/server";
import Link from "next/link";
import { redirect } from "next/navigation";

import { LotForm } from "@/components/lots/lot-form";
import { auth } from "@/lib/auth";
import { readLotDeliveries, readMyLots, readSellerZones } from "@/lib/storage/lot-service";

export const dynamic = "force-dynamic";

export default async function MyLotsPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);

  const session = await auth();
  if (!session?.user) redirect(`/${locale}/login?callbackUrl=/${locale}/me/lots`);

  const t = await getTranslations("lots");
  const [zones, mine] = await Promise.all([
    readSellerZones(session.user.id),
    readMyLots(session.user.id),
  ]);

  const buying = await Promise.all(
    mine.buying.map(async (lot) => ({ ...lot, deliveries: await readLotDeliveries(lot.id) })),
  );

  const head = "px-4 py-3 font-medium text-[11px] uppercase tracking-[0.18em] text-muted";
  const cell = "num px-4 py-3 text-right whitespace-nowrap";
  const hhmm = (iso: string) => iso.slice(11, 16);
  const day = (iso: string) => iso.slice(0, 10);
  const statusLabel = (status: string) => t(`status.${status}`);

  return (
    <main className="bg-bg min-h-[calc(100vh-4rem)]">
      <div className="max-w-[1100px] mx-auto px-4 md:px-12 py-12 md:py-16">
        <header className="mb-8 max-w-3xl">
          <h1 className="text-[28px] md:text-[40px] font-bold tracking-[-0.02em]">
            {t("mine.title")}
          </h1>
          <p className="text-muted mt-3 text-[15px] leading-[1.6] font-light">
            {t("mine.lead")}
          </p>
        </header>

        <section className="mb-10">
          <h2 className="text-[18px] font-semibold mb-3">{t("form.title")}</h2>
          {zones.length === 0 ? (
            <p data-testid="lots-no-storage" className="text-muted text-[14px] font-light max-w-3xl">
              {t("form.noStorage")}{" "}
              <Link href={`/${locale}/me/household`} className="text-accent underline">
                {t("form.household")}
              </Link>
            </p>
          ) : (
            <LotForm
              zones={zones}
              labels={{
                intro: t("form.intro"),
                zone: t("form.zone"),
                date: t("form.date"),
                fromHour: t("form.fromHour"),
                toHour: t("form.toHour"),
                volume: t("form.volume"),
                price: t("form.price"),
                submit: t("form.submit"),
                sending: t("form.sending"),
                usable: t("form.usable"),
              }}
            />
          )}
        </section>

        <section className="mb-10">
          <h2 className="text-[18px] font-semibold mb-3">{t("mine.selling")}</h2>
          {mine.selling.length === 0 ? (
            <p className="text-muted text-[14px] font-light">{t("mine.noSelling")}</p>
          ) : (
            <div
              data-testid="lots-selling"
              className="rounded-lg border border-hairline bg-card overflow-x-auto"
            >
              <table className="w-full text-left">
                <thead>
                  <tr className="border-b border-hairline">
                    <th className={head}>{t("board.zone")}</th>
                    <th className={head}>{t("board.window")}</th>
                    <th className={`${head} text-right`}>{t("board.volume")}</th>
                    <th className={`${head} text-right`}>{t("mine.delivered")}</th>
                    <th className={`${head} text-right`}>{t("board.price")}</th>
                    <th className={head}>{t("mine.status")}</th>
                  </tr>
                </thead>
                <tbody>
                  {mine.selling.map((lot) => (
                    <tr key={lot.id} className="border-b border-hairline last:border-0">
                      <td className="px-4 py-3 text-[13px]">{lot.zoneCode}</td>
                      <td className="num px-4 py-3 text-[13px] whitespace-nowrap">
                        {day(lot.windowStart)} {hhmm(lot.windowStart)}–{hhmm(lot.windowEnd)}
                      </td>
                      <td className={cell}>{lot.offeredKwh}</td>
                      <td className={cell}>{lot.deliveredKwh}</td>
                      <td className={cell}>
                        {lot.pricePerKwh} {lot.currency}
                      </td>
                      <td className="px-4 py-3 text-[13px]">{statusLabel(lot.status)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="mb-10">
          <h2 className="text-[18px] font-semibold mb-3">{t("mine.buying")}</h2>
          {buying.length === 0 ? (
            <p className="text-muted text-[14px] font-light">
              {t("mine.noBuying")}{" "}
              <Link href={`/${locale}/wholesale`} className="text-accent underline">
                {t("mine.toBoard")}
              </Link>
            </p>
          ) : (
            <div data-testid="lots-buying" className="space-y-4">
              {buying.map((lot) => (
                <div key={lot.id} className="rounded-lg border border-hairline bg-card p-5">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <div className="font-semibold text-[15px]">
                      {lot.zoneCode} · {day(lot.windowStart)} {hhmm(lot.windowStart)}–
                      {hhmm(lot.windowEnd)}
                    </div>
                    <div className="text-[13px] text-muted">{statusLabel(lot.status)}</div>
                  </div>
                  <p className="num mt-2 text-[13px] text-muted font-light">
                    {t("mine.progress", {
                      delivered: lot.deliveredKwh,
                      offered: lot.offeredKwh,
                      price: lot.pricePerKwh,
                      currency: lot.currency,
                    })}
                  </p>
                  {lot.deliveries.length > 0 && (
                    <ul className="mt-3 space-y-1 text-[12px] text-muted font-light">
                      {lot.deliveries.map((row) => (
                        <li key={row.intervalStart} className="num">
                          {hhmm(row.intervalStart)} — {row.amountKwh} kWh, {row.fiatAmount}{" "}
                          {lot.currency}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>

        <p className="text-[13px] font-light">
          <Link href={`/${locale}/wholesale`} className="text-accent underline">
            {t("mine.board")}
          </Link>
        </p>
      </div>
    </main>
  );
}
