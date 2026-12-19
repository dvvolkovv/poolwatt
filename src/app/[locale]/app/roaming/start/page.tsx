// Экран 5 единого ТЗ — «Подтверждение старта»: тариф по составляющим, цена,
// сумма удержания, выбор объёма.
//
// Сегодня у экрана четыре честных состояния, и все четыре он умеет назвать:
// хаб не подключён, точки нет в каталоге, у разъёма нет тарифа, наценка не
// задана. Пятое — «считается» — появится, когда владелец назовёт размер
// наценки; шестое, «зарядка пошла», — когда у криптоэквайринга появится
// исполнитель.

import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { auth } from "@/lib/auth";
import { acquiring } from "@/lib/emsp/payment-port";
import { quoteForConnector } from "@/lib/emsp/driver-quote";
import { Screen } from "@/components/mobile/screen";
import { RoamingStartForm } from "@/components/mobile/roaming-start-form";

export const dynamic = "force-dynamic";

/** Сколько кВт·ч берут одним нажатием; 30 — число ТЗ по умолчанию. */
const AMOUNTS = [10, 20, 30, 50];

export default async function RoamingStartScreen({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ evse?: string; connector?: string; kwh?: string }>;
}) {
  const { locale } = await params;
  const { evse, connector, kwh } = await searchParams;
  setRequestLocale(locale);

  const session = await auth();
  if (!session?.user) {
    redirect(`/${locale}/login?callbackUrl=/${locale}/app/roaming`);
  }
  if (!evse || !connector) notFound();

  const planned = Number(kwh) > 0 ? Number(kwh) : 30;
  const attempt = await quoteForConnector({
    evseId: evse,
    connectorId: connector,
    targetKwh: planned,
  });

  const t = await getTranslations("appRoaming");
  const acq = acquiring();

  const reasons: Record<string, string> = {
    HUB_CLOSED: `${t("closed")} ${t("closedHint")}`,
    EVSE_UNKNOWN: t("unknownEvse"),
    TARIFF_UNKNOWN: t("tariffMissing"),
    MARKUP_NOT_SET: t("markupMissing"),
    ACQUIRING_CLOSED: t("acquiringMissing"),
    ACQUIRING_NOT_BUILT: t("acquiringMissing"),
  };

  const amountLinks = (
    <div className="mt-2 flex gap-2">
      {AMOUNTS.map((value) => (
        <Link
          key={value}
          href={`/${locale}/app/roaming/start?evse=${encodeURIComponent(evse)}&connector=${encodeURIComponent(connector)}&kwh=${value}`}
          className={`num rounded-lg border px-3 py-2 text-[14px] ${
            value === planned ? "border-accent text-accent" : "border-hairline text-muted"
          }`}
        >
          {value} {t("kwh")}
        </Link>
      ))}
    </div>
  );

  if (!attempt.ok) {
    return (
      <Screen title={t("startTitle")} back={`/${locale}/app/roaming`}>
        <p className="num mt-1 text-[13px] text-muted">{evse}</p>
        <p
          className="mt-4 rounded-lg border border-hairline px-3 py-2 text-[13px] leading-snug text-muted"
          data-testid="roaming-start-closed"
        >
          {reasons[attempt.code] ?? t("closed")}
        </p>
        <div className="mt-5">
          <span className="text-[12px] uppercase tracking-[0.16em] text-muted">{t("amount")}</span>
          {amountLinks}
        </div>
      </Screen>
    );
  }

  const { quote, location, operator, connector: plug } = attempt;
  const fmt = (value: number) => `${value.toFixed(2)} ${quote.currency}`;

  return (
    <Screen title={t("startTitle")} back={`/${locale}/app/roaming/l/${location.id}`}>
      <p className="mt-1 text-[15px]">{location.name}</p>
      <p className="text-[13px] text-muted">
        {location.address}, {location.city}
      </p>
      <p className="mt-2 text-[13px]">{t("supplier", { operator: operator.name })}</p>
      <p className="mt-0.5 text-[12px] leading-snug text-muted">{t("intermediary")}</p>

      <p className="num mt-3 text-[13px] text-muted">
        {plug.standard}
        {plug.maxPowerKw !== null && ` · ${plug.maxPowerKw} ${t("kw")}`}
      </p>

      <div className="mt-5">
        <span className="text-[12px] uppercase tracking-[0.16em] text-muted">{t("amount")}</span>
        {amountLinks}
      </div>

      <ul className="mt-5 space-y-1.5 text-[14px]">
        {quote.breakdown.lines.map((line, index) => (
          <li key={index} className="flex justify-between gap-3">
            <span className="text-muted">
              {t(`lineType.${line.type}`)}
              <span className="num ml-2">
                {line.quantity} × {line.unitPrice}
              </span>
            </span>
            <span className="num">{fmt(line.amount)}</span>
          </li>
        ))}
        <li className="flex justify-between gap-3">
          <span className="text-muted">{t("cpoPrice")}</span>
          <span className="num">{fmt(quote.cpoTotal)}</span>
        </li>
        <li className="flex justify-between gap-3">
          <span className="text-muted">{t("markup")}</span>
          <span className="num">{fmt(quote.markupTotal)}</span>
        </li>
        <li className="flex justify-between gap-3 border-t border-hairline pt-1.5 font-medium">
          <span>{t("total")}</span>
          <span className="num">{fmt(quote.total)}</span>
        </li>
        {quote.eurTotal !== null && quote.currency !== "EUR" && (
          <li className="flex justify-between gap-3">
            <span className="text-muted">EUR</span>
            <span className="num">{quote.eurTotal.toFixed(2)}</span>
          </li>
        )}
      </ul>

      {quote.eurUnavailableReason && (
        <p className="mt-1.5 text-[12px] leading-snug text-muted">{t("eurNone")}</p>
      )}

      <p className="mt-4 flex justify-between gap-3 text-[14px]">
        <span className="text-muted">{t("hold")}</span>
        <span className="num">{fmt(quote.holdAmount)}</span>
      </p>
      <p className="mt-1 text-[12px] leading-snug text-muted">{t("holdHint")}</p>

      {!acq.ok && (
        <p
          className="mt-4 rounded-lg border border-hairline px-3 py-2 text-[13px] leading-snug text-muted"
          data-testid="roaming-start-closed"
        >
          {t("acquiringMissing")}
        </p>
      )}

      <RoamingStartForm
        evseId={attempt.evse.evseId}
        connectorId={plug.connectorId}
        kwh={quote.estimateKwh}
        expiresAt={quote.expiresAt.getTime()}
        disabled={!acq.ok}
        labels={{
          start: t("start"),
          // Секунды считает браузер, поэтому в строку уходит её же
          // подстановка: переводить её второй раз в клиенте значило бы держать
          // второй словарь.
          expires: t("expires", { seconds: "{seconds}" }),
          failures: {
            HUB_CLOSED: t("closed"),
            EVSE_UNKNOWN: t("unknownEvse"),
            TARIFF_UNKNOWN: t("tariffMissing"),
            MARKUP_NOT_SET: t("markupMissing"),
            ACQUIRING_CLOSED: t("acquiringMissing"),
            ACQUIRING_NOT_BUILT: t("acquiringMissing"),
          },
          failureFallback: t("closed"),
        }}
      />
    </Screen>
  );
}
