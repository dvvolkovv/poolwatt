// §21 — страница председателя кооператива: паи, собрания, выплаты.
//
// До этого прогона у председателя не было ни одной страницы: правка паёв,
// созыв собрания и расчёт выплаты существовали только как методы `/v1` или
// вообще только как функция, которую никто не звал. Выплату при этом нельзя
// было сделать никак — доля члена считалась и не выплачивалась.

import { getTranslations, setRequestLocale } from "next-intl/server";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { readChairMeetings, readCoopBoard } from "@/lib/exchange/coop-service";
import { previewPayout, readCoopPayouts } from "@/lib/exchange/coop-payout-service";
import { coopPayoutContractOpen } from "@/lib/exchange/gates";
import { MeetingForm, CloseMeetingButton } from "@/components/coop/meeting-form";
import { PayoutForm } from "@/components/coop/payout-form";
import { SettleButton } from "@/components/coop/settle-button";
import { SharesForm } from "@/components/coop/shares-form";

export const dynamic = "force-dynamic";

function day(at: Date | null): string {
  return at ? at.toISOString().slice(0, 10) : "—";
}

/** Прошлый месяц: его и закрывают, когда выручка за него уже пришла. */
function lastMonth(): string {
  const now = new Date();
  const at = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  return at.toISOString().slice(0, 7);
}

export default async function CoopChairPage({
  params,
}: {
  params: Promise<{ locale: string; id: string }>;
}) {
  const { locale, id } = await params;
  setRequestLocale(locale);

  const session = await auth();
  if (!session?.user) redirect(`/${locale}/login?callbackUrl=/${locale}/me/coop/${id}/chair`);

  // Чужой кооператив и несуществующий отвечают одинаково — так решено в
  // `assertCoopChair`, и страница не должна отвечать иначе, чем метод.
  let board;
  try {
    board = await readCoopBoard(id, session.user.id);
  } catch {
    notFound();
  }

  const t = await getTranslations("coopChair");
  const [payouts, meetings, treasury] = await Promise.all([
    readCoopPayouts(id, session.user.id),
    readChairMeetings(id, session.user.id),
    previewPayout({ coopId: id, userId: session.user.id, amount: 0 }),
  ]);
  const contractOpen = coopPayoutContractOpen();

  const money = (v: number) => `${v.toFixed(2)} ${board.currency}`;

  return (
    <div className="max-w-3xl">
      <Link
        href={`/${locale}/me/coop/${id}`}
        prefetch={false}
        className="text-[13px] text-muted underline hover:text-foreground"
      >
        ← {board.coopName}
      </Link>

      <div className="mt-4 text-[11px] uppercase tracking-[0.18em] text-muted">{t("eyebrow")}</div>
      <h1 className="mb-2 text-[28px] font-bold">{t("title")}</h1>
      <p className="mb-10 text-[13px] text-muted">{t("intro")}</p>

      <section className="mb-12" data-testid="chair-payouts">
        <h2 className="mb-2 text-[13px] uppercase tracking-[0.14em] text-muted">
          {t("payoutsSection")}
        </h2>
        <p className="mb-1 text-[12px] text-muted">{t("payoutsHelp")}</p>
        {!contractOpen && (
          <p className="mb-4 text-[12px] text-muted" data-testid="chair-contract-note">
            {t("contractHelp")}
          </p>
        )}

        <p className="mb-3 text-sm">
          {t("treasury")}:{" "}
          <span className="num font-semibold" data-testid="chair-treasury">
            {money(treasury.treasuryAvailable)}
          </span>
        </p>

        <PayoutForm
          coopId={id}
          currency={board.currency}
          defaultMonth={lastMonth()}
          labels={{
            month: t("month"),
            amount: t("amount"),
            note: t("note"),
            preview: t("preview"),
            pay: t("pay"),
            treasury: t("treasury"),
            shortfall: t("shortfall"),
            willReceive: t("willReceive"),
            shares: t("shares"),
            done: t("payoutDone"),
          }}
        />

        <h3 className="mb-2 mt-8 text-[12px] uppercase tracking-[0.14em] text-muted">
          {t("period")}
        </h3>
        {payouts.length === 0 ? (
          <p className="text-sm text-muted">{t("noPayouts")}</p>
        ) : (
          <ul className="divide-y divide-hairline text-sm" data-testid="chair-payout-list">
            {payouts.map((p) => (
              <li key={p.id} className="flex flex-wrap items-baseline justify-between gap-3 py-2">
                <span className="num">
                  {day(p.periodStart)} — {day(p.periodEnd)}
                </span>
                <span className="text-[12px] text-muted">
                  <span className="num">{money(p.incomeAmount)}</span> · {t("rail")}:{" "}
                  {t(`rail${p.rail}`)} · {t(`status${p.status}`)} ·{" "}
                  <span className="num">
                    {p.paidCount}/{p.memberCount}
                  </span>{" "}
                  {t("paidOf")}
                  {p.status !== "SETTLED" && (
                    <>
                      {" · "}
                      <SettleButton coopId={id} payoutId={p.id} label={t("settle")} />
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="mb-12" data-testid="chair-shares">
        <h2 className="mb-2 text-[13px] uppercase tracking-[0.14em] text-muted">
          {t("sharesSection")}
        </h2>
        <p className="mb-4 text-[12px] text-muted">{t("sharesHelp")}</p>
        <p className="mb-3 text-sm">
          {t("totalShares")}: <span className="num font-semibold">{board.totalShares}</span>
        </p>
        <ul className="divide-y divide-hairline text-sm">
          {board.members.map((m) => (
            <li key={m.memberId} className="flex flex-wrap items-center justify-between gap-3 py-2">
              <span>
                {m.name ?? m.username}
                <span className="ml-2 text-[12px] text-muted">
                  {m.status}
                  {m.sharePercent != null && (
                    <>
                      {" · "}
                      <span className="num">{m.sharePercent}%</span> {t("share")}
                    </>
                  )}
                </span>
              </span>
              <SharesForm
                coopId={id}
                memberId={m.memberId}
                shares={m.shares}
                label={t("save")}
              />
            </li>
          ))}
        </ul>
      </section>

      <section data-testid="chair-meetings">
        <h2 className="mb-2 text-[13px] uppercase tracking-[0.14em] text-muted">
          {t("meetingsSection")}
        </h2>
        <p className="mb-4 text-[12px] text-muted">{t("meetingsHelp")}</p>

        <MeetingForm
          coopId={id}
          labels={{
            question: t("question"),
            options: t("options"),
            closesAt: t("closesAt"),
            open: t("open"),
          }}
        />

        {meetings.length === 0 ? (
          <p className="mt-6 text-sm text-muted">{t("noMeetings")}</p>
        ) : (
          <ul className="mt-6 divide-y divide-hairline text-sm">
            {meetings.map((m) => (
              <li key={m.id} className="space-y-1 py-3">
                <div className="flex flex-wrap items-baseline justify-between gap-3">
                  <span className="font-medium">{m.question}</span>
                  <span className="text-[12px] text-muted">
                    <span className="num">{m.ballots}</span> {t("ballots")} ·{" "}
                    <span className="num">{day(m.closedAt ?? m.closesAt)}</span>
                    {m.status === "OPEN" && (
                      <>
                        {" · "}
                        <CloseMeetingButton coopId={id} voteId={m.id} label={t("close")} />
                      </>
                    )}
                  </span>
                </div>
                {m.result && (
                  <p className="text-[12px] text-muted">
                    {m.result.tallies
                      .map((tally) => `${tally.option}: ${tally.votes}`)
                      .join(" · ")}
                    {m.result.winner && ` · ${t("winner")}: ${m.result.winner}`}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
