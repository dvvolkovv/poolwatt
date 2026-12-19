// Лист чека роуминговой зарядки — экран 7 единого ТЗ. Один и тот же для
// телефона и для печати: напечатанный чек не должен отличаться от показанного.
//
// Серверный компонент со своими переводами: подписи ему нужны десятками, и
// протаскивать их через страницу значило бы переписывать словарь дважды.
//
// Время — в часовом поясе станции, а не телефона: требование ТЗ, и
// единственный способ, которым чек сходится с чеком оператора.

import { getTranslations } from "next-intl/server";
import type { ReceiptView } from "@/lib/emsp/receipt-view";

function when(at: Date, timeZone: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  }).format(at);
}

function duration(seconds: number, units: { h: string; min: string }): string {
  const hh = Math.floor(seconds / 3600);
  const mm = Math.floor((seconds % 3600) / 60);
  return hh > 0 ? `${hh} ${units.h} ${mm} ${units.min}` : `${mm} ${units.min}`;
}

export async function RoamingReceiptSheet({
  view,
  locale,
  station,
}: {
  view: ReceiptView;
  locale: string;
  station: { name: string; address: string | null };
}) {
  const t = await getTranslations("appRoaming");
  const fmt = (value: number) => `${value.toFixed(2)} ${view.currency}`;
  const units = { h: t("hoursShort"), min: t("minutesShort") };

  return (
    <section data-testid="roaming-receipt">
      <h2 className="text-[17px] font-semibold">{station.name}</h2>
      {station.address && <p className="text-[13px] text-muted">{station.address}</p>}

      <p className="mt-2 text-[13px]">{t("supplier", { operator: view.energySupplier })}</p>
      <p className="mt-0.5 text-[12px] leading-snug text-muted">{t("intermediary")}</p>

      <dl className="mt-4 space-y-1.5 text-[14px]">
        <div className="flex justify-between gap-3">
          <dt className="text-muted">{t("energy")}</dt>
          <dd className="num">
            {view.energyKwh.toFixed(3)} {t("kwh")}
          </dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted">{t("time")}</dt>
          <dd className="num">{duration(view.durationSec, units)}</dd>
        </div>
        {view.parkingSec > 0 && (
          <div className="flex justify-between gap-3">
            <dt className="text-muted">{t("parking")}</dt>
            <dd className="num">{duration(view.parkingSec, units)}</dd>
          </div>
        )}
        <div className="flex justify-between gap-3">
          <dt className="text-muted">{t("from")}</dt>
          <dd className="num">{when(view.startedAt, view.timeZone, locale)}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted">{t("to")}</dt>
          <dd className="num">{when(view.endedAt, view.timeZone, locale)}</dd>
        </div>
      </dl>

      <ul className="mt-4 space-y-1.5 border-t border-hairline pt-3 text-[14px]">
        {view.lines.map((line, index) => (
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
          <span className="num">{fmt(view.cpoTotal)}</span>
        </li>
        <li className="flex justify-between gap-3">
          <span className="text-muted">{t("markup")}</span>
          <span className="num">
            {view.markupTotal === null ? t("notYet") : fmt(view.markupTotal)}
          </span>
        </li>
        <li className="flex justify-between gap-3 border-t border-hairline pt-1.5 font-medium">
          <span>{t("total")}</span>
          <span className="num">{fmt(view.total)}</span>
        </li>
        {view.eurTotal !== null && view.currency !== "EUR" && (
          <li className="flex justify-between gap-3">
            <span className="text-muted">EUR</span>
            <span className="num">{view.eurTotal.toFixed(2)}</span>
          </li>
        )}
      </ul>

      {view.eurUnavailableReason && (
        <p className="mt-1.5 text-[12px] leading-snug text-muted">{t("eurNone")}</p>
      )}

      <dl className="mt-4 space-y-1.5 border-t border-hairline pt-3 text-[14px]">
        <div className="flex justify-between gap-3">
          <dt className="text-muted">{t("vat", { country: view.vatCountry || "—" })}</dt>
          <dd className="num">{view.vatAmount === null ? "—" : fmt(view.vatAmount)}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted">{t("hold")}</dt>
          <dd className="num">{fmt(view.holdAmount)}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted">{t("captured")}</dt>
          <dd className="num">{view.captured === null ? t("notYet") : fmt(view.captured)}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted">{t("released")}</dt>
          <dd className="num">{view.released === null ? t("notYet") : fmt(view.released)}</dd>
        </div>
        <div className="flex justify-between gap-3">
          <dt className="text-muted">{t("cdrId")}</dt>
          <dd className="num text-[12px]">{view.cdrId}</dd>
        </div>
      </dl>

      {view.vatAmount === null && (
        <p className="mt-1.5 text-[12px] leading-snug text-muted">{t("vatNone")}</p>
      )}
      {view.overHold > 0 && (
        <p className="mt-1.5 text-[12px] leading-snug text-muted" data-testid="roaming-over-hold">
          {t("overHold", { amount: fmt(view.overHold) })}
        </p>
      )}
    </section>
  );
}
