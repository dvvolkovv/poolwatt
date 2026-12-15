// Чек §46 за зарядку, оплаченную в PLWT — раздел 5.5 поручения 2026-12-15.
//
// Открыт любому, у кого есть код: водитель платит из своего кошелька Trientes
// и учётной записи Poolwatt может не иметь вовсе. Кода хватает и не хватает
// ровно настолько, насколько надо — 16 случайных знаков не угадываются, а
// личных данных в чеке нет: адрес водителя сокращён, денег нет совсем.

import { setRequestLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { readPlwtReceiptByCode } from "@/lib/plwt/receipt";

export const dynamic = "force-dynamic";

export default async function PlwtReceiptPage({
  params,
}: {
  params: Promise<{ locale: string; code: string }>;
}) {
  const { locale, code } = await params;
  setRequestLocale(locale);

  const receipt = await readPlwtReceiptByCode(code);
  if (!receipt) notFound();

  const t = await getTranslations("plwt.receipt");

  return (
    <main className="mx-auto max-w-[480px] px-4 py-12">
      <div className="text-[13px] font-bold tracking-[0.22em] text-accent">POOLWATT</div>
      <h1 className="mt-4 text-[24px] font-bold" data-testid="plwt-receipt">
        {t("title")}
      </h1>
      <p className="mt-1 text-[13px] text-muted">{t("hint")}</p>

      {receipt.simulated && (
        <p
          className="mt-5 rounded-lg border border-hairline bg-card px-4 py-3 text-[18px] font-bold text-down"
          data-testid="plwt-simulated"
        >
          {t("simulated")}
        </p>
      )}

      <dl className="mt-6 rounded-lg border border-hairline bg-card p-5 text-[13px]">
        <Row label={t("point")} value={receipt.pointName} />
        {receipt.pointAddress && <Row label={t("address")} value={receipt.pointAddress} />}
        <Row
          label={t("connector")}
          value={`${receipt.connectorType}, ${receipt.connectorPowerKw} kW`}
        />
        <Row label={t("startedAt")} value={stamp(receipt.startedAt)} />
        <Row label={t("endedAt")} value={stamp(receipt.endedAt)} />
        <Row label={t("kwh")} value={`${receipt.deliveredKwh} kWh`} strong />
        <Row label={t("captured")} value={`${receipt.capturedPlwt} PLWT`} strong />
        <Row label={t("refunded")} value={`${receipt.refundedPlwt} PLWT`} />
        {receipt.payerShort && <Row label={t("payer")} value={receipt.payerShort} />}
      </dl>

      <dl className="mt-4 rounded-lg border border-hairline bg-card p-5 text-[13px]">
        <Row label={t("closeBlock")} value={receipt.closeBlock ?? "—"} />
        <Row label={t("closeTx")} value={receipt.closeTx ?? "—"} />
        <Row label={t("closeReason")} value={receipt.closeReason ?? "—"} />
      </dl>

      <p className="mt-4 text-[12px] text-muted">{t("noMoney")}</p>
    </main>
  );
}

/** Время в UTC: чек читают и водитель, и станция, и они бывают в разных зонах. */
function stamp(value: string | null): string {
  return value ? `${value.slice(0, 16).replace("T", " ")} UTC` : "—";
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex justify-between gap-4 border-b border-hairline py-1.5 last:border-0">
      <dt className="text-muted">{label}</dt>
      <dd className={`num text-right ${strong ? "font-semibold" : ""}`}>{value}</dd>
    </div>
  );
}
