// The wholesale trading terminal — ТЗ §6 and §9 "Веб-терминал оптового
// потребителя": order book of the zone and interval on the left, the order
// form on the right, the trader's own orders below.

import { setRequestLocale, getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import Link from "next/link";
import { auth } from "@/lib/auth";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { num, numOrNull } from "@/lib/exchange/decimal";
import { readIntervalLadder, readOrderBook } from "@/lib/exchange/order-service";
import { intervalStartFor } from "@/lib/exchange/zone-service";
import {
  formatInterval,
  ladderIntervals,
  pickInterval,
  pickZone,
} from "@/lib/exchange/terminal-view";
import { readWallets } from "@/lib/exchange/wallet-service";
import { OrderTicket } from "@/components/exchange/order-ticket";
import { IntervalLadder } from "@/components/exchange/interval-ladder";
import { BookSide } from "@/components/exchange/book-side";
import { MyOrders, type MyOrderRow } from "@/components/exchange/my-orders";

export const dynamic = "force-dynamic";

/** How many delivery intervals the day-ahead strip offers (§6). */
const LADDER_LENGTH = 12;

export default async function ExchangePage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ zone?: string; interval?: string }>;
}) {
  const { locale } = await params;
  const { zone: zoneCode, interval } = await searchParams;
  setRequestLocale(locale);

  const t = await getTranslations("exchange");

  const zones = await prisma.gridZone.findMany({ orderBy: { code: "asc" } });
  if (zones.length === 0) notFound();
  const zone = pickZone(zones, zoneCode)!;

  // Default to the interval that is open for trading right now.
  const now = new Date();
  const currentInterval = intervalStartFor(now, zone.intervalMinutes);
  const intervalStart = pickInterval(zone.intervalMinutes, interval, now);

  const book = await readOrderBook(zone.id, intervalStart);

  const session = await auth();
  const userId = session?.user?.id ?? null;

  // US-06 — the intervals still on offer, starting with the one running now.
  // A selected interval further out stays on the strip, so a link bookmarked
  // for tomorrow still shows where it sits.
  const ladder = await readIntervalLadder(
    zone.id,
    ladderIntervals(now, zone.intervalMinutes, LADDER_LENGTH, intervalStart),
    userId,
  );

  const [wallets, myOrders, recentTrades] = await Promise.all([
    userId ? readWallets(userId) : Promise.resolve([]),
    userId
      ? prisma.order.findMany({
          where: { zoneId: zone.id, wallet: { ownerUserId: userId } },
          orderBy: { createdAt: "desc" },
          take: 20,
        })
      : Promise.resolve([]),
    prisma.trade.findMany({
      where: { zoneId: zone.id },
      orderBy: { executedAt: "desc" },
      take: 12,
      select: { id: true, amountKwh: true, price: true, executedAt: true },
    }),
  ]);

  const wallet = wallets.find((w) => w.zoneId === zone.id) ?? null;
  const maxAsk = Math.max(1, ...book.asks.map((a) => a.amountKwh));
  const maxBid = Math.max(1, ...book.bids.map((b) => b.amountKwh));

  return (
    <main className="bg-bg min-h-[calc(100vh-4rem)]">
      <div className="max-w-[1600px] mx-auto px-4 md:px-12 xl:px-20 py-8 md:py-12">
        <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="text-[11px] uppercase tracking-[0.18em] text-muted">
              {t("eyebrow")}
            </div>
            <h1 className="text-[28px] font-bold">{t("title")}</h1>
          </div>
          <nav className="flex gap-2 text-sm">
            {zones.map((z) => (
              <Link
                key={z.id}
                href={`/${locale}/exchange?zone=${z.code}`}
                prefetch={false}
                className={`px-3 py-1.5 rounded border ${
                  z.id === zone.id
                    ? "border-accent text-accent"
                    : "border-hairline text-muted hover:text-foreground"
                }`}
              >
                {z.code}
              </Link>
            ))}
          </nav>
        </header>

        <section className="grid grid-cols-2 md:grid-cols-5 gap-3 mb-8">
          <Stat label={t("stats.interval")} value={formatInterval(intervalStart, zone.intervalMinutes)} />
          <Stat
            label={t("stats.spot")}
            value={fmtPrice(numOrNull(zone.spotPrice), zone.currency)}
          />
          <Stat
            label={t("stats.corridor")}
            value={
              book.corridor
                ? `${book.corridor.min.toFixed(4)} – ${book.corridor.max.toFixed(4)}`
                : "—"
            }
          />
          <Stat label={t("stats.bestBid")} value={fmtPrice(book.bestBid, zone.currency)} />
          <Stat label={t("stats.bestAsk")} value={fmtPrice(book.bestAsk, zone.currency)} />
        </section>

        <IntervalLadder
          rows={ladder}
          basePath={`/${locale}/exchange`}
          zoneCode={zone.code}
          intervalMinutes={zone.intervalMinutes}
          selected={intervalStart}
          currentInterval={currentInterval}
          labels={{
            title: t("ladder.title"),
            now: t("ladder.now"),
            bid: t("ladder.bid"),
            ask: t("ladder.ask"),
            mine: t("ladder.mine"),
          }}
        />

        <div className="grid grid-cols-1 lg:grid-cols-[1fr_360px] gap-8">
          <section>
            <h2 className="text-[13px] uppercase tracking-[0.14em] text-muted mb-3">
              {t("book.title")}
            </h2>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <BookSide
                title={t("book.bids")}
                rows={book.bids}
                max={maxBid}
                tone="up"
                currency={zone.currency}
                emptyLabel={t("book.empty")}
              />
              <BookSide
                title={t("book.asks")}
                rows={book.asks}
                max={maxAsk}
                tone="down"
                currency={zone.currency}
                emptyLabel={t("book.empty")}
              />
            </div>

            <h2 className="text-[13px] uppercase tracking-[0.14em] text-muted mt-10 mb-3">
              {t("trades.title")}
            </h2>
            {recentTrades.length === 0 ? (
              <p className="text-sm text-muted">{t("trades.empty")}</p>
            ) : (
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-hairline text-left text-muted">
                    <th className="py-2">{t("trades.time")}</th>
                    <th className="text-right">{t("trades.amount")}</th>
                    <th className="text-right">{t("trades.price")}</th>
                  </tr>
                </thead>
                <tbody>
                  {recentTrades.map((tr) => (
                    <tr key={tr.id} className="border-b border-hairline">
                      <td className="py-2 num text-muted">
                        {tr.executedAt.toISOString().slice(11, 16)}
                      </td>
                      <td className="text-right num">{num(tr.amountKwh).toFixed(3)}</td>
                      <td className="text-right num">{num(tr.price).toFixed(4)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <aside>
            {userId ? (
              <OrderTicket
                zoneId={zone.id}
                zoneCode={zone.code}
                currency={zone.currency}
                intervalStart={intervalStart.toISOString()}
                bestBid={book.bestBid}
                bestAsk={book.bestAsk}
                corridor={book.corridor}
                kwhBalance={wallet?.availableKwh ?? 0}
                availableFiat={wallet?.availableFiat ?? 0}
                labels={{
                  title: t("ticket.title"),
                  buy: t("ticket.buy"),
                  sell: t("ticket.sell"),
                  market: t("ticket.market"),
                  limit: t("ticket.limit"),
                  amount: t("ticket.amount"),
                  price: t("ticket.price"),
                  interval: t("ticket.interval"),
                  estimate: t("ticket.estimate"),
                  reserve: t("ticket.reserve"),
                  availableKwh: t("ticket.availableKwh"),
                  availableFiat: t("ticket.availableFiat"),
                  submit: t("ticket.submit"),
                  corridorHint: t("ticket.corridorHint"),
                  filled: t("ticket.filled"),
                  rejected: t("ticket.rejected"),
                }}
              />
            ) : (
              <div className="border border-hairline rounded p-4 text-sm">
                <p className="text-muted mb-3">{t("ticket.loginRequired")}</p>
                <Link
                  href={`/${locale}/login?callbackUrl=/${locale}/exchange`}
                  className="underline"
                >
                  {t("ticket.login")}
                </Link>
              </div>
            )}

            {userId && (
              <div className="mt-8">
                <MyOrders
                  rows={myOrders.map(toOrderRow)}
                  currency={zone.currency}
                  intervalMinutes={zone.intervalMinutes}
                  now={now}
                  labels={{
                    title: t("myOrders.title"),
                    empty: t("myOrders.empty"),
                    cancel: t("myOrders.cancel"),
                    filled: t("myOrders.filled"),
                    spot: t("myOrders.spot"),
                    reserved: t("myOrders.reserved"),
                    delivering: t("myOrders.delivering"),
                  }}
                />
              </div>
            )}
          </aside>
        </div>
      </div>
    </main>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="border border-hairline rounded p-3">
      <div className="text-[11px] uppercase tracking-[0.14em] text-muted">{label}</div>
      <div className="text-[16px] num mt-1">{value}</div>
    </div>
  );
}

function fmtPrice(value: number | null, currency: string): string {
  return value == null ? "—" : `${value.toFixed(4)} ${currency}`;
}

/** Заявка из базы в том виде, в каком её читает общий список. */
function toOrderRow(o: {
  id: string;
  side: string;
  status: string;
  amountKwh: Prisma.Decimal;
  limitPrice: Prisma.Decimal | null;
  filledKwh: Prisma.Decimal;
  reservedFiat: Prisma.Decimal;
  rejectReason: string | null;
  intervalStart: Date | null;
}): MyOrderRow {
  return {
    id: o.id,
    side: o.side as "BUY" | "SELL",
    status: o.status,
    amountKwh: num(o.amountKwh),
    limitPrice: numOrNull(o.limitPrice),
    filledKwh: num(o.filledKwh),
    reservedFiat: num(o.reservedFiat),
    rejectReason: o.rejectReason,
    intervalStart: o.intervalStart,
  };
}
