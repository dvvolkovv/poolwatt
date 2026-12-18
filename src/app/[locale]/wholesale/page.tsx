// Доска лотов хранилищ — этап 4 единого ТЗ: «сетевые и сбытовые компании
// покупают энергию из хранилищ в нужные им часы».
//
// Открыта всем, потому что лот — публичное предложение: сбытовая компания
// должна видеть, что на площадке вообще есть, ещё до того, как заведёт учётку
// и ключ. Покупка — кнопкой для вошедшего или методом `/v1/storage-lots`.
//
// Чего страница не обещает: поставки в сеть и на балансирующий рынок. Пока
// гейт `gridSalesOpen` закрыт, лот кончается кошельком участника площадки, и
// это написано словами, а не спрятано в условиях.

import { getTranslations, setRequestLocale } from "next-intl/server";
import Link from "next/link";

import { BuyLotButton } from "@/components/lots/buy-lot-button";
import { gridSalesOpen } from "@/lib/exchange/gates";
import { auth } from "@/lib/auth";
import { SUPPORTED_LOCALES } from "@/lib/locales";
import { readOpenLots } from "@/lib/storage/lot-service";

export const dynamic = "force-dynamic";

const SITE = "https://poolwatt.com";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "lots" });
  return {
    title: t("seo.title"),
    description: t("seo.description"),
    alternates: {
      canonical: `${SITE}/${locale}/wholesale`,
      languages: Object.fromEntries(
        SUPPORTED_LOCALES.map((l) => [l, `${SITE}/${l}/wholesale`]),
      ),
    },
  };
}

export default async function WholesalePage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);

  const t = await getTranslations("lots");
  const [lots, session] = await Promise.all([readOpenLots({}), auth()]);

  const head = "px-4 py-3 font-medium text-[11px] uppercase tracking-[0.18em] text-muted";
  const cell = "num px-4 py-3 text-right whitespace-nowrap";
  const hhmm = (iso: string) => iso.slice(11, 16);
  const day = (iso: string) => iso.slice(0, 10);

  return (
    <main className="bg-bg min-h-[calc(100vh-4rem)]">
      <div className="max-w-[1100px] mx-auto px-4 md:px-12 py-12 md:py-16">
        <header className="mb-8 max-w-3xl">
          <h1 className="text-[28px] md:text-[40px] font-bold tracking-[-0.02em]">
            {t("title")}
          </h1>
          <p className="text-muted mt-3 text-[15px] leading-[1.6] font-light">{t("lead")}</p>
        </header>

        <section className="mb-10 max-w-3xl">
          <h2 className="text-[18px] font-semibold mb-3">{t("how.title")}</h2>
          <ul className="space-y-2 text-[14px] font-light">
            {["window", "pay", "reliability", "registry"].map((key) => (
              <li key={key} className="flex gap-2">
                <span aria-hidden className="text-accent">
                  —
                </span>
                <span>{t(`how.${key}`)}</span>
              </li>
            ))}
          </ul>
          {/* Статуса агрегатора нет ни в одной стране — говорим это здесь, а не
              мелким шрифтом внизу. */}
          <p className="mt-4 text-[13px] text-muted font-light">
            {gridSalesOpen() ? t("how.gridOpen") : t("how.gridClosed")}
          </p>
        </section>

        <section className="mb-10">
          <h2 className="text-[18px] font-semibold mb-3">{t("board.title")}</h2>
          {lots.length === 0 ? (
            <p data-testid="lots-empty" className="text-muted text-[14px] font-light max-w-3xl">
              {t("board.empty")}
            </p>
          ) : (
            <div
              data-testid="lots-board"
              className="rounded-lg border border-hairline bg-card overflow-x-auto"
            >
              <table className="w-full text-left">
                <thead>
                  <tr className="border-b border-hairline">
                    <th className={head}>{t("board.zone")}</th>
                    <th className={head}>{t("board.window")}</th>
                    <th className={`${head} text-right`}>{t("board.volume")}</th>
                    <th className={`${head} text-right`}>{t("board.price")}</th>
                    <th className={`${head} text-right`}>{t("board.cost")}</th>
                    <th className={head}>{t("board.seller")}</th>
                    <th className={head} />
                  </tr>
                </thead>
                <tbody>
                  {lots.map((lot) => (
                    <tr
                      key={lot.id}
                      data-testid={`lot-row-${lot.id}`}
                      className="border-b border-hairline last:border-0"
                    >
                      <td className="px-4 py-3 text-[13px]">
                        <div className="font-semibold">{lot.zoneCode}</div>
                        <div className="text-[12px] text-muted">{lot.zoneName}</div>
                      </td>
                      <td className="num px-4 py-3 text-[13px] whitespace-nowrap">
                        <div>{day(lot.windowStart)}</div>
                        <div className="text-[12px] text-muted">
                          {hhmm(lot.windowStart)}–{hhmm(lot.windowEnd)}
                        </div>
                      </td>
                      <td className={cell}>{lot.offeredKwh} kWh</td>
                      <td className={cell}>
                        {lot.pricePerKwh} {lot.currency}
                      </td>
                      <td className={cell}>
                        {lot.cost} {lot.currency}
                      </td>
                      <td className="px-4 py-3 text-[13px]">
                        <div>{lot.sellerName}</div>
                        <div className="num text-[12px] text-muted">
                          {lot.reliabilityPct == null
                            ? t("board.noHistory")
                            : t("board.reliability", { pct: lot.reliabilityPct })}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right">
                        {session?.user ? (
                          <BuyLotButton
                            lotId={lot.id}
                            labels={{
                              buy: t("board.buy"),
                              working: t("board.working"),
                              purpose: t("board.purpose"),
                            }}
                          />
                        ) : (
                          <Link
                            href={`/${locale}/login?callbackUrl=/${locale}/wholesale`}
                            className="text-accent text-[13px] underline"
                          >
                            {t("board.signIn")}
                          </Link>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className="max-w-3xl">
          <h2 className="text-[18px] font-semibold mb-3">{t("api.title")}</h2>
          <p className="text-muted text-[13px] font-light mb-3">{t("api.intro")}</p>
          <pre className="rounded-lg border border-hairline bg-card-alt p-4 text-[12px] overflow-x-auto">
            <code>{`curl -H "Authorization: Bearer pwt_u_…" \\
  "https://poolwatt.com/api/v1/storage-lots?zone=SK"

curl -X POST -H "Authorization: Bearer pwt_u_…" \\
  -H "Idempotency-Key: $(uuidgen)" -H "Content-Type: application/json" \\
  -d '{"purpose":"evening peak"}' \\
  "https://poolwatt.com/api/v1/storage-lots/<id>/buy"`}</code>
          </pre>
          <p className="mt-3 text-[13px] font-light">
            <Link
              href={`/${locale}/me/settings/api-tokens`}
              className="text-accent underline"
            >
              {t("api.keys")}
            </Link>
          </p>
          <p className="mt-4 text-[13px] font-light">
            <Link href={`/${locale}/me/lots`} className="text-accent underline">
              {t("api.sell")}
            </Link>
          </p>
        </section>
      </div>
    </main>
  );
}
