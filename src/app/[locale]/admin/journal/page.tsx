// «Журнал» — ред. 7 §4. Входы и действия администраторов, только ADMIN.
//
// Права проверяются здесь, до чтения данных, и ещё раз в каждой функции
// чтения `journal.ts` — по базе, а не по куке (ревью 7b, А2). На layout
// одного не полагаемся: в App Router он не перерисовывается при переходах.
//
// Только чтение: ни одной кнопки, которая правила бы или удаляла строку
// журнала, здесь нет — сторож `src/lib/audit/append-only.test.ts`.

import { notFound, redirect } from "next/navigation";
import { setRequestLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { auth } from "@/lib/auth";
import { isPlatformOperator } from "@/lib/admin/access";
import {
  cursorParam,
  parseJournalFilters,
  readActionJournal,
  readLoginJournal,
  usernamesFor,
  type JournalFilters,
} from "@/lib/audit/journal";
import { LOGIN_OUTCOMES, NICK_NO_ACCOUNT, NOT_A_LOGIN } from "@/lib/audit/login-events";

const stamp = (d: Date) => d.toISOString().slice(0, 19).replace("T", " ");

function query(filters: JournalFilters, patch: Partial<Record<string, string | number | undefined>>) {
  const params = new URLSearchParams();
  const base: Record<string, string | number | undefined> = {
    kind: filters.kind,
    account: filters.account,
    ip: filters.ip,
    outcome: filters.outcome,
    from: filters.from?.toISOString().slice(0, 10),
    to: filters.to?.toISOString().slice(0, 10),
    ...patch,
  };
  for (const [key, value] of Object.entries(base)) {
    if (value !== undefined && value !== "") params.set(key, String(value));
  }
  return `?${params.toString()}`;
}

function change(before: unknown, after: unknown): string {
  const show = (v: unknown) => (v === null || v === undefined ? "—" : JSON.stringify(v));
  if (before === null || before === undefined) return show(after);
  return `${show(before)} → ${show(after)}`;
}

export default async function AdminJournalPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  // Права — до первого чтения журнала (А2).
  const session = await auth();
  if (!session?.user) redirect(`/${locale}/login?callbackUrl=/${locale}/admin/journal`);
  const viewerId = session.user.id;
  if (!(await isPlatformOperator(viewerId))) notFound();
  const filters = parseJournalFilters(await searchParams);
  const t = await getTranslations("adminJournal");
  const href = (patch: Partial<Record<string, string | number | undefined>>) =>
    `/${locale}/admin/journal${query(filters, patch)}`;

  const tab = (kind: "logins" | "actions") => (
    <Link
      href={href({ kind, page: undefined, after: undefined })}
      prefetch={false}
      className={`px-3 py-1 rounded-full border border-hairline ${
        filters.kind === kind ? "bg-foreground text-bg" : "text-muted"
      }`}
    >
      {t(`tabs.${kind}`)}
    </Link>
  );

  return (
    <div>
      <h1 className="text-[28px] font-bold mb-2">{t("title")}</h1>
      <p className="text-sm text-muted mb-6">{t("intro")}</p>

      <div className="flex gap-2 mb-4 text-sm">
        {tab("logins")}
        {tab("actions")}
      </div>

      <form className="flex flex-wrap gap-2 mb-6 text-sm">
        <input type="hidden" name="kind" value={filters.kind} />
        <input name="account" defaultValue={filters.account ?? ""} placeholder={t("filter.account")} className="border border-hairline rounded px-2 py-1 w-40" />
        <input name="ip" defaultValue={filters.ip ?? ""} placeholder={t("filter.ip")} className="border border-hairline rounded px-2 py-1 w-40 num" />
        {filters.kind === "logins" && (
          <select name="outcome" defaultValue={filters.outcome ?? ""} className="border border-hairline rounded px-2 py-1">
            <option value="">{t("filter.outcomeAll")}</option>
            {LOGIN_OUTCOMES.map((o) => (
              <option key={o} value={o}>{o}</option>
            ))}
          </select>
        )}
        <label className="flex items-center gap-1 text-muted">
          {t("filter.from")}
          <input type="date" name="from" defaultValue={filters.from?.toISOString().slice(0, 10) ?? ""} className="border border-hairline rounded px-2 py-1 num" />
        </label>
        <label className="flex items-center gap-1 text-muted">
          {t("filter.to")}
          <input type="date" name="to" defaultValue={filters.to?.toISOString().slice(0, 10) ?? ""} className="border border-hairline rounded px-2 py-1 num" />
        </label>
        <button type="submit" className="px-3 py-1 border border-hairline rounded">{t("filter.apply")}</button>
      </form>

      {filters.kind === "logins" ? (
        <Logins viewerId={viewerId} filters={filters} href={href} />
      ) : (
        <Actions viewerId={viewerId} filters={filters} href={href} />
      )}
    </div>
  );
}

type Href = (patch: Partial<Record<string, string | number | undefined>>) => string;

async function Logins({ viewerId, filters, href }: { viewerId: string; filters: JournalFilters; href: Href }) {
  const t = await getTranslations("adminJournal");
  const { rows, total, more } = await readLoginJournal(viewerId, filters);
  if (rows.length === 0) return <p className="text-sm text-muted">{t("empty")}</p>;

  return (
    <>
      <p className="text-sm text-muted mb-2">{t("total", { count: total })}</p>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-hairline text-left text-muted">
              <th className="py-2">{t("table.at")}</th>
              <th>{t("table.account")}</th>
              <th>{t("table.method")}</th>
              <th>{t("table.outcome")}</th>
              <th>{t("table.ip")}</th>
              <th>{t("table.userAgent")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-b border-hairline align-top">
                <td className="py-2 num whitespace-nowrap">{stamp(r.at)}</td>
                <td>
                  {/* Введённая строка не хранится — только пометка и длина (Б7). */}
                  {r.username
                    ? `@${r.username}`
                    : r.login === NOT_A_LOGIN && r.loginLength !== null
                      ? t("notALogin", { length: r.loginLength })
                      : r.login === NICK_NO_ACCOUNT && r.loginLength !== null
                        ? t("unknownLogin", { length: r.loginLength })
                        : "—"}
                </td>
                <td>{r.method}</td>
                <td>{r.outcome}</td>
                <td className="num">{r.ip ?? "—"}</td>
                <td className="text-muted max-w-[320px] truncate" title={r.userAgent ?? ""}>{r.userAgent ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <Pager filters={filters} href={href} next={more ? cursorParam(rows[rows.length - 1]) : null} />
    </>
  );
}

async function Actions({ viewerId, filters, href }: { viewerId: string; filters: JournalFilters; href: Href }) {
  const t = await getTranslations("adminJournal");
  const { rows, more } = await readActionJournal(viewerId, filters);
  if (rows.length === 0) return <p className="text-sm text-muted">{t("empty")}</p>;
  const names = await usernamesFor(viewerId, rows.flatMap((r) => [r.actor, r.target.split("/")[1] ?? ""]));
  const who = (id: string) => (names.has(id) ? `@${names.get(id)}` : id);

  return (
    <>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-hairline text-left text-muted">
              <th className="py-2">{t("table.at")}</th>
              <th>{t("table.actor")}</th>
              <th>{t("table.action")}</th>
              <th>{t("table.target")}</th>
              <th>{t("table.ip")}</th>
              <th>{t("table.change")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const [type, id = ""] = r.target.split("/");
              return (
                <tr key={r.id} className="border-b border-hairline align-top">
                  <td className="py-2 num whitespace-nowrap">{stamp(r.at)}</td>
                  <td>{who(r.actor)}</td>
                  <td>{r.action}</td>
                  <td>{type}/{who(id)}</td>
                  <td className="num">{r.ip ?? "—"}</td>
                  <td className="text-muted max-w-[420px] break-all">{change(r.before, r.after)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <Pager filters={filters} href={href} next={more ? cursorParam(rows[rows.length - 1]) : null} />
    </>
  );
}

/**
 * Листание курсором (Б13): «дальше» продолжает с последней показанной строки,
 * «назад» ведёт в начало — сколько бы ни листали, каждая страница читает не
 * больше ста строк. Потолок — JOURNAL_MAX_PAGE, дальше нужно сузить фильтр.
 */
async function Pager({ filters, href, next }: { filters: JournalFilters; href: Href; next: string | null }) {
  const t = await getTranslations("adminJournal");
  if (filters.page === 1 && !next) return null;
  return (
    <div className="flex gap-4 mt-4 text-sm">
      {filters.page > 1 && (
        <Link href={href({ page: undefined, after: undefined })} prefetch={false} className="underline">
          ← {t("prev")}
        </Link>
      )}
      {next && (
        <Link href={href({ page: filters.page + 1, after: next })} prefetch={false} className="underline">
          {t("next")} →
        </Link>
      )}
    </div>
  );
}
