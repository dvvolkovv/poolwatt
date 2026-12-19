// Экран 8 единого ТЗ — история роуминговых зарядок: сеансы с суммой и
// состоянием, фильтр по датам, выгрузка CSV.
//
// Читает тем же читателем, что и выгрузка, и ничего не считает сам.

import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { auth } from "@/lib/auth";
import { readDriverSessions } from "@/lib/emsp/driver-sessions";
import { Screen } from "@/components/mobile/screen";

export const dynamic = "force-dynamic";

function when(at: Date, timeZone: string | null, locale: string): string {
  try {
    return new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: timeZone ?? "UTC",
    }).format(at);
  } catch {
    return at.toISOString().slice(0, 16).replace("T", " ");
  }
}

export default async function RoamingHistoryScreen({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ from?: string; to?: string; cursor?: string }>;
}) {
  const { locale } = await params;
  const { from, to, cursor } = await searchParams;
  setRequestLocale(locale);

  const session = await auth();
  if (!session?.user) {
    redirect(`/${locale}/login?callbackUrl=/${locale}/app/roaming/history`);
  }

  const t = await getTranslations("appRoaming");

  const parse = (raw?: string) => {
    if (!raw) return undefined;
    const value = new Date(raw);
    return Number.isNaN(value.getTime()) ? undefined : value;
  };

  const page = await readDriverSessions(session.user.id, {
    from: parse(from),
    to: parse(to),
    cursor: cursor ?? null,
  });

  const query = new URLSearchParams();
  if (from) query.set("from", from);
  if (to) query.set("to", to);

  return (
    <Screen title={t("historyTitle")} back={`/${locale}/app/roaming`}>
      <form method="get" className="mt-3 flex items-end gap-2">
        <label className="flex-1">
          <span className="text-[12px] uppercase tracking-[0.16em] text-muted">{t("from")}</span>
          <input
            type="date"
            name="from"
            defaultValue={from ?? ""}
            className="mt-1 w-full rounded-lg border border-hairline bg-card-alt px-3 py-2 text-[15px]"
          />
        </label>
        <label className="flex-1">
          <span className="text-[12px] uppercase tracking-[0.16em] text-muted">{t("to")}</span>
          <input
            type="date"
            name="to"
            defaultValue={to ?? ""}
            className="mt-1 w-full rounded-lg border border-hairline bg-card-alt px-3 py-2 text-[15px]"
          />
        </label>
        <button type="submit" className="rounded-lg border border-hairline px-3 py-2 text-[14px]">
          {t("apply")}
        </button>
      </form>

      <a
        href={`/api/v1/charging/sessions?format=csv${query.size ? `&${query}` : ""}`}
        className="mt-3 block text-[13px] text-muted"
        data-testid="roaming-history-csv"
      >
        {t("exportCsv")}
      </a>

      {page.rows.length === 0 ? (
        <p className="mt-6 text-[13px] text-muted" data-testid="roaming-history-empty">
          {t("noSessions")}
        </p>
      ) : (
        <ul className="mt-4 space-y-3">
          {page.rows.map((row) => (
            <li key={row.id} className="rounded-xl border border-hairline p-3">
              <Link href={`/${locale}/app/roaming/s/${row.id}`} className="block">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-[15px]">{row.locationName ?? row.evseId}</span>
                  <span className="num text-[15px]">
                    {row.runningCost === null
                      ? "—"
                      : `${row.runningCost.toFixed(2)} ${row.currency}`}
                  </span>
                </div>
                <div className="mt-0.5 flex items-baseline justify-between gap-3 text-[12px] text-muted">
                  <span>{when(row.startedAt ?? row.createdAt, row.timeZone, locale)}</span>
                  <span className="num">
                    {row.energyKwh.toFixed(2)} {t("kwh")}
                  </span>
                </div>
                <p className="mt-0.5 text-[12px] text-muted">{t(`status.${row.status}`)}</p>
              </Link>
              {row.hasCdr && (
                <Link
                  href={`/${locale}/app/roaming/s/${row.id}/receipt`}
                  className="mt-2 inline-block text-[13px] text-accent"
                >
                  {t("receiptOpen")}
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}

      {page.nextCursor && (
        <Link
          href={`/${locale}/app/roaming/history?${new URLSearchParams({
            ...(from ? { from } : {}),
            ...(to ? { to } : {}),
            cursor: page.nextCursor,
          })}`}
          className="mt-4 block rounded-xl border border-hairline px-4 py-3 text-center text-[15px]"
        >
          {t("more")}
        </Link>
      )}
    </Screen>
  );
}
