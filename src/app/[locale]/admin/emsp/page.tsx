// Мониторинг шлюза eMSP — задача 1.2.6 бэклога этапа 1 и раздел «Мониторинг»
// документа архитектуры.
//
// До этой страницы работу шлюза нельзя было увидеть нигде: возраст выгрузок
// печатал скрипт, долю неудач считала нагрузочная проба, и отказ хаба
// становился виден тогда, когда приходила жалоба водителя.
//
// Страница ничего не считает сама — вся мера живёт в `gateway-health.ts`.
// Права проверяются здесь, до первого чтения, а не только в layout: в App
// Router layout не перерисовывается при переходах.

import { notFound, redirect } from "next/navigation";
import Link from "next/link";
import { getTranslations, setRequestLocale } from "next-intl/server";

import { auth } from "@/lib/auth";
import { isPlatformOperator } from "@/lib/admin/access";
import {
  AVAILABILITY_FLOOR,
  COMMANDS_SHOWN,
  readGatewayHealth,
} from "@/lib/emsp/gateway-health";
import { PRIMARY_HUB_ID } from "@/lib/emsp/hubs";

export const dynamic = "force-dynamic";

const TH = "border-b border-hairline text-left text-[11px] uppercase tracking-[0.14em] text-muted";

const stamp = (at: Date | null) => (at ? at.toISOString().slice(0, 19).replace("T", " ") : "—");

/** Возраст словами. Единицы — строками интерфейса: страницу читают на 30 языках. */
function age(
  ms: number | null,
  words: { never: string; minutes: (n: number) => string; hours: (n: number) => string; days: (n: number) => string },
): string {
  if (ms === null) return words.never;
  const minutes = Math.round(ms / 60_000);
  if (minutes < 90) return words.minutes(minutes);
  const hours = Math.round(minutes / 60);
  return hours < 48 ? words.hours(hours) : words.days(Math.round(hours / 24));
}

export default async function AdminEmspPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);

  const session = await auth();
  if (!session?.user) redirect(`/${locale}/login?callbackUrl=/${locale}/admin/emsp`);
  if (!(await isPlatformOperator(session.user.id))) notFound();

  const t = await getTranslations("adminEmsp");
  const now = new Date();
  const health = await readGatewayHealth(PRIMARY_HUB_ID, now);

  const stateWord =
    health.failures.state === "idle"
      ? t("stateIdle")
      : health.failures.state === "attention"
        ? t("stateAttention")
        : t("stateOk");

  return (
    <div>
      <h1 className="text-[22px] font-semibold">{t("title")}</h1>
      <p className="mb-4 mt-1 max-w-[90ch] text-[13px] text-muted">{t("intro")}</p>

      <div className="mb-8 flex flex-wrap items-center gap-x-6 gap-y-2 text-[13px]">
        <span data-testid="emsp-gate">
          {t("gate")}:{" "}
          <span className={health.gateOpen ? "" : "text-amber-400"}>
            {health.gateOpen ? t("gateOpen") : t("gateClosed")}
          </span>
        </span>
        <span className="text-muted">{t("updatedAt", { at: stamp(now) })}</span>
        <Link
          href={`/${locale}/admin/emsp/reconciliation`}
          prefetch={false}
          className="text-[13px] underline decoration-hairline underline-offset-4"
        >
          {t("recon.title")} →
        </Link>
      </div>

      <section className="mb-10">
        <h2 className="mb-1 text-[16px] font-semibold">
          {t("failures.title")}{" "}
          <span
            data-testid="emsp-failure-state"
            className={
              health.failures.state === "attention" ? "text-red-400" : "text-muted"
            }
          >
            — {stateWord}
          </span>
        </h2>
        <p className="mb-3 max-w-[90ch] text-[13px] text-muted">{t("failures.intro")}</p>

        {health.failures.state === "idle" ? (
          <p className="text-[13px] text-muted" data-testid="emsp-failures-empty">
            {t("failures.none")}
          </p>
        ) : (
          <>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[36rem] text-[13px]" data-testid="emsp-failures">
                <thead>
                  <tr className={TH}>
                    <th className="py-2 pr-4">{t("failures.module")}</th>
                    <th className="py-2 pr-4">{t("failures.answers")}</th>
                    <th className="py-2 pr-4">{t("failures.failed")}</th>
                    <th className="py-2">{t("failures.share")}</th>
                  </tr>
                </thead>
                <tbody>
                  {health.failures.modules.map((row) => (
                    <tr key={row.module} className="border-b border-hairline">
                      <td className="py-2 pr-4">{row.module}</td>
                      <td className="num py-2 pr-4">{row.total}</td>
                      <td className="num py-2 pr-4">{row.failed}</td>
                      <td
                        className={`num py-2 ${row.failed > 0 ? "text-red-400" : ""}`}
                      >
                        {(row.share * 100).toFixed(1)} %
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-[12px] text-muted">
              {t("failures.total", {
                failed: health.failures.failed,
                total: health.failures.total,
              })}
              {" · "}
              {t("failures.floor", { floor: (AVAILABILITY_FLOOR * 100).toFixed(1) })}
            </p>
          </>
        )}
      </section>

      <section className="mb-10">
        <h2 className="mb-3 text-[16px] font-semibold">{t("freshness.title")}</h2>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[44rem] text-[13px]" data-testid="emsp-freshness">
            <thead>
              <tr className={TH}>
                <th className="py-2 pr-4">{t("freshness.what")}</th>
                <th className="py-2 pr-4">{t("freshness.action")}</th>
                <th className="py-2 pr-4">{t("freshness.lastOk")}</th>
                <th className="py-2">{t("freshness.age")}</th>
              </tr>
            </thead>
            <tbody>
              {health.freshness.map((row) => (
                <tr key={row.action} className="border-b border-hairline">
                  <td className="py-2 pr-4">{row.what}</td>
                  <td className="py-2 pr-4">{row.action}</td>
                  <td className="num py-2 pr-4 whitespace-nowrap">{stamp(row.lastOkAt)}</td>
                  <td
                    className={`num py-2 ${row.state === "fresh" ? "" : "text-amber-400"}`}
                  >
                    {age(row.ageMs, {
                      never: t("freshness.never"),
                      minutes: (n) => t("freshness.ageMinutes", { n }),
                      hours: (n) => t("freshness.ageHours", { n }),
                      days: (n) => t("freshness.ageDays", { n }),
                    })}
                    {row.state === "stale" && ` — ${t("freshness.stale")}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!health.stale.ok && (
          <p className="mt-2 max-w-[90ch] text-[12px] text-amber-400">
            {t("freshness.staleWarning")}
          </p>
        )}
      </section>

      <section className="mb-10">
        <h2 className="mb-1 text-[16px] font-semibold">{t("commands.title")}</h2>
        <p className="mb-3 max-w-[90ch] text-[13px] text-muted">{t("commands.intro")}</p>

        {health.commands.unanswered.length === 0 && health.commands.refused.length === 0 ? (
          <p className="text-[13px] text-muted" data-testid="emsp-commands-empty">
            {t("commands.none")}
          </p>
        ) : (
          <div className="space-y-6" data-testid="emsp-commands">
            {/* Два числа, а не одно: без ответа — наша поломка, отказ — их. */}
            {health.commands.unanswered.length > 0 && (
              <div>
                <h3 className="text-[14px] font-semibold text-red-400">
                  {t("commands.unanswered", { count: health.commands.unanswered.length })}
                </h3>
                <p className="mb-2 max-w-[90ch] text-[12px] text-muted">
                  {t("commands.unansweredHelp")}
                </p>
                <table className="w-full min-w-[36rem] text-[13px]">
                  <thead>
                    <tr className={TH}>
                      <th className="py-2 pr-4">{t("commands.when")}</th>
                      <th className="py-2 pr-4">{t("commands.command")}</th>
                      <th className="py-2">{t("commands.session")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {health.commands.unanswered.slice(0, COMMANDS_SHOWN).map((row, i) => (
                      <tr key={`${row.correlationId}-${i}`} className="border-b border-hairline">
                        <td className="num py-2 pr-4 whitespace-nowrap">
                          {stamp(row.receivedAt)}
                        </td>
                        <td className="py-2 pr-4">{row.action}</td>
                        <td className="py-2">
                          {row.correlationId ?? (
                            <span className="text-muted">{t("commands.noSession")}</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {health.commands.refused.length > 0 && (
              <div>
                <h3 className="text-[14px] font-semibold text-amber-400">
                  {t("commands.refused", { count: health.commands.refused.length })}
                </h3>
                <p className="mb-2 max-w-[90ch] text-[12px] text-muted">
                  {t("commands.refusedHelp")}
                </p>
                <table className="w-full min-w-[44rem] text-[13px]">
                  <thead>
                    <tr className={TH}>
                      <th className="py-2 pr-4">{t("commands.when")}</th>
                      <th className="py-2 pr-4">{t("commands.command")}</th>
                      <th className="py-2 pr-4">{t("commands.session")}</th>
                      <th className="py-2">{t("commands.error")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {health.commands.refused.slice(0, COMMANDS_SHOWN).map((row, i) => (
                      <tr key={`${row.correlationId}-${i}`} className="border-b border-hairline">
                        <td className="num py-2 pr-4 whitespace-nowrap">
                          {stamp(row.receivedAt)}
                        </td>
                        <td className="py-2 pr-4">{row.action}</td>
                        <td className="py-2 pr-4">
                          {row.correlationId ?? (
                            <span className="text-muted">{t("commands.noSession")}</span>
                          )}
                        </td>
                        <td className="py-2 text-muted">{row.error ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </section>

      <section>
        <h2 className="mb-3 text-[16px] font-semibold">{t("stuck.title")}</h2>
        {health.stuck.overDay === 0 && health.stuck.overTwoDays === 0 ? (
          <p className="text-[13px] text-muted" data-testid="emsp-stuck-empty">
            {t("stuck.none")}
          </p>
        ) : (
          <ul className="space-y-1 text-[13px]" data-testid="emsp-stuck">
            <li className={health.stuck.overDay > 0 ? "text-amber-400" : "text-muted"}>
              {t("stuck.overDay", { count: health.stuck.overDay })}
            </li>
            <li className={health.stuck.overTwoDays > 0 ? "text-red-400" : "text-muted"}>
              {t("stuck.overTwoDays", { count: health.stuck.overTwoDays })}
            </li>
          </ul>
        )}
        <p className="mt-2 max-w-[90ch] text-[12px] text-muted">{t("stuck.help")}</p>
      </section>
    </div>
  );
}
