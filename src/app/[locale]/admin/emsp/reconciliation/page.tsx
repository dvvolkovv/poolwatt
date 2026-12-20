// Сверка роуминга для оператора — задача 1.2.5 бэклога этапа 1: «страница
// расхождений за период с выгрузкой и разбором по сеансам».
//
// До этой страницы `reconcile()` не звался ниоткуда, а состояние «закрыт» у
// периода было недостижимо: служба есть, вызывающего нет. Та же болезнь была у
// коридоров роуминга до страницы §8.
//
// Чисел чужой стороны здесь не выдумывается ни одного: перечень вводит человек,
// у которого открыт портал хаба. Формат перечня — наш простейший; выгрузку
// портала Hubject никто ещё не видел, и соответствие ей делается при онбординге.

import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { getTranslations, setRequestLocale } from "next-intl/server";

import { isPlatformOperator } from "@/lib/admin/access";
import { auth } from "@/lib/auth";
import {
  ReconcileCloseButton,
  ReconcileRunForm,
} from "@/components/admin/roaming-reconciliation-forms";
import { hubRoamingOpen } from "@/lib/exchange/gates";
import { PRIMARY_HUB_ID } from "@/lib/emsp/hubs";
import {
  readReconciliationPeriod,
  readReconciliationPeriods,
  type ReconciliationItemView,
} from "@/lib/emsp/reconciliation-view";

export const dynamic = "force-dynamic";

const TH = "border-b border-hairline text-left text-[11px] uppercase tracking-[0.14em] text-muted";

const day = (at: Date) => at.toISOString().slice(0, 10);
const stamp = (at: Date | null) => (at ? at.toISOString().slice(0, 16).replace("T", " ") : "—");

export default async function AdminRoamingReconciliationPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ period?: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);

  const session = await auth();
  if (!session?.user) {
    redirect(`/${locale}/login?callbackUrl=/${locale}/admin/emsp/reconciliation`);
  }
  if (!(await isPlatformOperator(session.user.id))) notFound();

  const t = await getTranslations("adminEmsp");
  const { period: periodId } = await searchParams;

  const periods = await readReconciliationPeriods(PRIMARY_HUB_ID);
  const detail = periodId ? await readReconciliationPeriod(periodId) : null;

  const kindWord = (kind: string) =>
    kind === "DAILY_CDR" ? t("recon.kindDaily") : t("recon.kindMonthly");

  const statusWord = (status: string) =>
    status === "MATCHED"
      ? t("recon.statusMatched")
      : status === "MISMATCHED"
        ? t("recon.statusMismatched")
        : status === "CLOSED"
          ? t("recon.statusClosed")
          : t("recon.statusOpen");

  const itemWord = (kind: ReconciliationItemView["kind"]) =>
    kind === "MISSING_OURS"
      ? t("recon.missingOurs")
      : kind === "MISSING_THEIRS"
        ? t("recon.missingTheirs")
        : t("recon.amountDiff");

  return (
    <div>
      <Link
        href={`/${locale}/admin/emsp`}
        prefetch={false}
        className="text-[13px] text-muted hover:text-foreground"
      >
        {t("recon.back")}
      </Link>
      <h1 className="mt-2 text-[22px] font-semibold">{t("recon.title")}</h1>
      <p className="mb-6 mt-1 max-w-[90ch] text-[13px] text-muted">{t("recon.intro")}</p>

      <section className="mb-10">
        <h2 className="mb-3 text-[16px] font-semibold">{t("recon.periods")}</h2>
        {periods.length === 0 ? (
          <div data-testid="recon-no-periods">
            <p className="text-[13px] text-muted">{t("recon.noPeriods")}</p>
            <p className="mt-1 max-w-[90ch] text-[12px] text-muted">{t("recon.noPeriodsHelp")}</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[64rem] text-[13px]" data-testid="recon-periods">
              <thead>
                <tr className={TH}>
                  <th className="py-2 pr-4">{t("recon.period")}</th>
                  <th className="py-2 pr-4">{t("recon.kind")}</th>
                  <th className="py-2 pr-4">{t("recon.status")}</th>
                  <th className="py-2 pr-4">{t("recon.ours")}</th>
                  <th className="py-2 pr-4">{t("recon.theirs")}</th>
                  <th className="py-2 pr-4">{t("recon.diff")}</th>
                  <th className="py-2 pr-4">{t("recon.margin")}</th>
                  <th className="py-2">{t("recon.open")}</th>
                </tr>
              </thead>
              <tbody>
                {periods.map((row) => (
                  <tr
                    key={row.id}
                    className="border-b border-hairline align-top"
                    data-testid={`recon-period-${row.id}`}
                  >
                    <td className="num py-2 pr-4 whitespace-nowrap">
                      {day(row.periodStart)} → {day(row.periodEnd)}
                    </td>
                    <td className="py-2 pr-4">{kindWord(row.kind)}</td>
                    <td className="py-2 pr-4">
                      <span className={row.diffCount > 0 ? "text-amber-400" : ""}>
                        {statusWord(row.status)}
                      </span>
                      {row.closedAt && (
                        <span className="block text-[11px] text-muted">
                          {t("recon.closed", { at: stamp(row.closedAt) })}
                        </span>
                      )}
                    </td>
                    <td className="num py-2 pr-4">
                      {row.ourCount} · {row.ourTotal.toFixed(2)} {row.currency}
                    </td>
                    <td className="num py-2 pr-4">
                      {row.theirCount} · {row.theirTotal.toFixed(2)} {row.currency}
                    </td>
                    <td className={`num py-2 pr-4 ${row.diffCount > 0 ? "text-red-400" : ""}`}>
                      {row.diffCount} · {row.diffTotal.toFixed(2)}
                    </td>
                    <td className="num py-2 pr-4">{row.marginTotal.toFixed(2)}</td>
                    <td className="py-2">
                      <Link
                        href={`/${locale}/admin/emsp/reconciliation?period=${row.id}`}
                        prefetch={false}
                        className="underline decoration-hairline underline-offset-4"
                      >
                        {t("recon.open")}
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {detail && (
        <section className="mb-10" data-testid="recon-detail">
          <h2 className="mb-1 text-[16px] font-semibold">
            {t("recon.items")} — {day(detail.period.periodStart)} →{" "}
            {day(detail.period.periodEnd)}
          </h2>
          <div className="mb-3 flex flex-wrap items-center gap-3 text-[13px]">
            <a
              href={`/api/v1/admin/roaming/reconciliation/${detail.period.id}/export`}
              className="underline decoration-hairline underline-offset-4"
              data-testid="recon-export"
            >
              {t("recon.export")}
            </a>
            {detail.period.status !== "CLOSED" && (
              <ReconcileCloseButton
                periodId={detail.period.id}
                labels={{ close: t("recon.close"), closing: t("recon.closing") }}
              />
            )}
            <span className="text-[12px] text-muted">{t("recon.closeHelp")}</span>
          </div>

          {detail.items.length === 0 ? (
            <p className="text-[13px] text-muted" data-testid="recon-no-items">
              {t("recon.noItems")}
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[72rem] text-[13px]" data-testid="recon-items">
                <thead>
                  <tr className={TH}>
                    <th className="py-2 pr-4">{t("recon.cdrId")}</th>
                    <th className="py-2 pr-4">{t("recon.discrepancy")}</th>
                    <th className="py-2 pr-4">{t("recon.ours")}</th>
                    <th className="py-2 pr-4">{t("recon.theirs")}</th>
                    <th className="py-2 pr-4">{t("recon.diff")}</th>
                    <th className="py-2 pr-4">{t("recon.session")}</th>
                    <th className="py-2 pr-4">{t("recon.driver")}</th>
                    <th className="py-2 pr-4">{t("recon.evse")}</th>
                    <th className="py-2 pr-4">{t("recon.operator")}</th>
                    <th className="py-2 pr-4">{t("recon.ended")}</th>
                    <th className="py-2">{t("recon.captured")}</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.items.map((item) => (
                    <tr key={item.id} className="border-b border-hairline align-top">
                      <td className="py-2 pr-4 break-all">{item.cdrId}</td>
                      <td className="py-2 pr-4">{itemWord(item.kind)}</td>
                      <td className="num py-2 pr-4">
                        {item.ourTotal === null ? "—" : item.ourTotal.toFixed(2)}
                      </td>
                      <td className="num py-2 pr-4">
                        {item.theirTotal === null ? "—" : item.theirTotal.toFixed(2)}
                      </td>
                      <td className="num py-2 pr-4 text-red-400">{item.diff.toFixed(2)}</td>
                      {/* Строка без сеанса подписана словами: пустые ячейки
                          прочли бы как «данные не загрузились», а это самое
                          дорогое расхождение из трёх. */}
                      {item.sessionId === null ? (
                        <td className="py-2 pr-4 text-muted" colSpan={6}>
                          {t("recon.noSession")}
                        </td>
                      ) : (
                        <>
                          <td className="py-2 pr-4 break-all">{item.sessionId}</td>
                          <td className="py-2 pr-4">{item.driver ?? "—"}</td>
                          <td className="py-2 pr-4">{item.evseId ?? "—"}</td>
                          <td className="py-2 pr-4">{item.operatorName ?? "—"}</td>
                          <td className="num py-2 pr-4 whitespace-nowrap">
                            {stamp(item.endedAt)}
                          </td>
                          <td className="num py-2">
                            {item.capturedAmount === null
                              ? "—"
                              : item.capturedAmount.toFixed(2)}
                          </td>
                        </>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      <section>
        <h2 className="mb-1 text-[16px] font-semibold">{t("recon.runTitle")}</h2>
        <p className="mb-4 max-w-[90ch] text-[13px] text-muted">{t("recon.runHelp")}</p>
        {!hubRoamingOpen() && (
          <p className="mb-3 text-[13px] text-amber-400" data-testid="recon-gate-closed">
            {t("recon.gateClosed")}
          </p>
        )}
        <ReconcileRunForm
          labels={{
            kind: t("recon.runKind"),
            kindDaily: t("recon.kindDaily"),
            kindMonthly: t("recon.kindMonthly"),
            start: t("recon.runStart"),
            list: t("recon.runList"),
            run: t("recon.run"),
            running: t("recon.running"),
            ranOk: t("recon.ranOk", { diffCount: "{diffCount}" }),
          }}
        />
      </section>
    </div>
  );
}
