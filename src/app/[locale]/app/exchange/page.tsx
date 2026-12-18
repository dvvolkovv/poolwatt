// Биржа в телефоне — терминал §6 и §9 в одну колонку. Просьба владельца
// 2026-12-06: «добавь раздел „Биржа“ в мобильное приложение».
//
// Своего экрана у биржи в §22 нет: список экранов приложения писался под
// водителя и просьюмера, а торговля жила только в браузере. Но и то и другое
// здесь — тот же терминал: зона, интервал поставки, книга заявок, своя
// заявка и свои заявки. Поэтому экран ничего не считает сам — читатели и
// действия те же, что на мониторе (`/exchange`), включая `submitOrder` с
// ключом идемпотентности §15 внутри `OrderTicket`.
//
// Разметка своя: одна колонка, книга под заявкой, лестница интервалов
// прокруткой вбок.

import Link from "next/link";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { Prisma } from "@prisma/client";
import { auth } from "@/lib/auth";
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
import { readStationOverview } from "@/lib/exchange/station-service";
import { readShellContext } from "@/lib/mobile/shell-context";
import { roundPrice } from "@/lib/exchange/precision";
import { accentStyle, DEFAULT_TILE_ACCENT } from "@/lib/cabinet/accents";
import { AppHeader } from "@/components/mobile/app-header";
import { TabScreen, SectionLabel, Screen } from "@/components/mobile/screen";
import { ZoneStrip } from "@/components/mobile/zone-strip";
import { ClosedTile } from "@/components/cabinet/tile";
import { ACTION_TILE_CLASS } from "@/components/mobile/mobile-board";
import { IntervalLadder } from "@/components/exchange/interval-ladder";
import { OrderTicket } from "@/components/exchange/order-ticket";
import { BookSide } from "@/components/exchange/book-side";
import { MyOrders, type MyOrderRow } from "@/components/exchange/my-orders";

export const dynamic = "force-dynamic";

/** Клеток на лестнице: на телефоне она прокручивается, но не бесконечно. */
const LADDER_LENGTH = 8;

/** Последних сделок в телефоне меньше, чем на мониторе: экран короче. */
const TRADES_SHOWN = 6;

export default async function MobileExchange({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ zone?: string; interval?: string }>;
}) {
  const { locale } = await params;
  const { zone: zoneCode, interval } = await searchParams;
  setRequestLocale(locale);

  // Гостя экран не выгоняет: §20 обещает ему цены, а книга заявок зоны —
  // это и есть цена. Нет только своей заявки и своих заявок: для них нужен
  // счёт, и на их месте стоит плитка входа.
  const session = await auth();
  const userId = session?.user?.id ?? null;

  const t = await getTranslations("exchange");
  const tx = await getTranslations("app.exchange");
  const tHome = await getTranslations("app.home");

  const zones = await prisma.gridZone.findMany({ orderBy: { code: "asc" } });
  const zone = pickZone(zones, zoneCode);
  if (!zone) {
    return (
      <Screen title={t("eyebrow")} back={`/${locale}/app`}>
        <p className="mt-4 text-[15px]" data-testid="exchange-nozone">
          {tx("noZone")}
        </p>
      </Screen>
    );
  }

  const now = new Date();
  const currentInterval = intervalStartFor(now, zone.intervalMinutes);
  const intervalStart = pickInterval(zone.intervalMinutes, interval, now);
  const basePath = `/${locale}/app/exchange`;

  const book = await readOrderBook(zone.id, intervalStart);

  const [ladder, wallets, myOrders, trades, producerCount] = await Promise.all([
    readIntervalLadder(
      zone.id,
      ladderIntervals(now, zone.intervalMinutes, LADDER_LENGTH, intervalStart),
      userId,
    ),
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
      take: TRADES_SHOWN,
      select: { id: true, amountKwh: true, price: true, executedAt: true },
    }),
    // §30.1 — сколько производителей уже прошли листинг. Цифра настоящая, а
    // плитка пока немая: своего экрана у листинга компаний на телефоне нет.
    prisma.producer.count(),
  ]);

  const ctx = userId ? await readShellContext(userId) : null;

  // §22.6, §30 — «моя станция» одной строкой: что она, сколько даёт и по
  // какому правилу продаёт. Экран станции — за плиткой в профиле.
  const myAsset = ctx?.hasAsset
    ? await prisma.asset.findFirst({
        where: { company: { ownerUserId: userId! } },
        orderBy: { name: "asc" },
        select: { id: true },
      })
    : null;
  const station = myAsset ? await readStationOverview(myAsset.id, now) : null;

  const wallet = wallets.find((w) => w.zoneId === zone.id) ?? null;
  const maxAsk = Math.max(1, ...book.asks.map((a) => a.amountKwh));
  const maxBid = Math.max(1, ...book.bids.map((b) => b.amountKwh));
  const spot = numOrNull(zone.spotPrice);

  return (
    <TabScreen
      header={
        <AppHeader
          locale={locale}
          username={session?.user?.username ?? null}
          status={ctx?.status ?? "GUEST"}
          unread={ctx ? ctx.counts.unreadChat + ctx.counts.workOrders : 0}
        />
      }
      title={t("eyebrow")}
    >
      {/* Полоса зон с ценами: выбор зоны и рынок в одном. Клетка ведёт на тот
          же экран с другой зоной в адресе, поэтому ссылка на зону работает. */}
      <div className="mt-3" data-testid="exchange-zones">
        <ZoneStrip
          zones={zones.map((z) => ({
            code: z.code,
            name: z.name,
            currency: z.currency,
            spot: z.spotPrice == null ? null : roundPrice(num(z.spotPrice)),
            updated: z.spotPriceAt
              ? tHome("updatedAt", {
                  time: z.spotPriceAt.toISOString().slice(11, 16),
                })
              : null,
          }))}
          locale={locale}
          activeCode={zone.code}
        />
      </div>

      {station && (
        <>
          <SectionLabel aside={tx("myStationHint")}>
            {tx("myStation")}
          </SectionLabel>
          <Link
            href={`/${locale}/app/station?asset=${station.assetId}`}
            prefetch={false}
            data-testid="exchange-my-station"
            className="flex items-center gap-3 rounded-2xl border border-hairline
                       bg-card px-4 py-3"
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13.5px]">
                {station.name}
                <span className="num ml-2 text-[12px] text-muted">
                  {station.capacityKw.toFixed(1)} kW
                </span>
              </span>
            </span>
            <span className="shrink-0 text-right">
              <span className="num block text-[14px] text-green">
                +{station.todayKwh.toFixed(3)}
              </span>
              <span className="block text-[11px] text-muted">{tx("perDay")}</span>
            </span>
          </Link>
        </>
      )}

      <section className="mt-4 grid grid-cols-2 gap-3" data-testid="exchange-figures">
        <Figure
          label={t("stats.interval")}
          value={formatInterval(intervalStart, zone.intervalMinutes)}
        />
        <Figure label={t("stats.spot")} value={fmtPrice(spot, zone.currency)} />
        <Figure label={t("stats.bestBid")} value={fmtPrice(book.bestBid, zone.currency)} />
        <Figure label={t("stats.bestAsk")} value={fmtPrice(book.bestAsk, zone.currency)} />
      </section>

      <div className="mt-6">
        <IntervalLadder
          rows={ladder}
          basePath={basePath}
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
      </div>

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
        <Link
          href={`/${locale}/login?callbackUrl=/${locale}/app/exchange`}
          className={`${ACTION_TILE_CLASS} mt-6 w-full`}
          data-testid="exchange-signin"
        >
          {tx("signInToTrade")}
        </Link>
      )}

      {userId && (
      <section className="mt-8">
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
      </section>
      )}

      <section className="mt-8">
        <h2 className="mb-3 text-[13px] uppercase tracking-[0.14em] text-muted">
          {t("book.title")}
        </h2>
        <div className="grid grid-cols-1 gap-6">
          <BookSide
            title={t("book.bids")}
            rows={book.bids}
            max={maxBid}
            tone="up"
            currency={zone.currency}
            emptyLabel={t("book.empty")}
            testId="book-bids"
          />
          <BookSide
            title={t("book.asks")}
            rows={book.asks}
            max={maxAsk}
            tone="down"
            currency={zone.currency}
            emptyLabel={t("book.empty")}
            testId="book-asks"
          />
        </div>
      </section>

      <section className="mt-8">
        <h2 className="mb-3 text-[13px] uppercase tracking-[0.14em] text-muted">
          {t("trades.title")}
        </h2>
        {trades.length === 0 ? (
          <p className="text-sm text-muted">{t("trades.empty")}</p>
        ) : (
          <ul className="text-sm divide-y divide-hairline" data-testid="exchange-trades">
            {trades.map((tr) => (
              <li key={tr.id} className="flex justify-between py-2">
                <span className="num text-muted">
                  {tr.executedAt.toISOString().slice(11, 16)}
                </span>
                <span className="num">{num(tr.amountKwh).toFixed(3)}</span>
                <span className="num">{num(tr.price).toFixed(4)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* §30.1, §47 — листинг компаний. Производителей уже видно на сайте, а
          зарядных сетей на бирже ещё нет: обе плитки немые и говорят об этом
          прямо, вместо того чтобы обещать экран, которого нет. */}
      <SectionLabel aside={tx("soon")}>{tx("companies")}</SectionLabel>
      <div
        style={accentStyle(DEFAULT_TILE_ACCENT)}
        className="grid grid-cols-2 gap-2.5"
      >
        <ClosedTile
          label={tx("producers")}
          glyph="✦"
          hint={String(producerCount)}
          testId="tile-producers"
        />
        <ClosedTile
          label={tx("networks")}
          glyph="⌁"
          hint={tx("networksSoon")}
          testId="tile-networks"
        />
      </div>
    </TabScreen>
  );
}

function Figure({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-hairline p-3">
      <div className="text-[11px] uppercase tracking-[0.14em] text-muted">{label}</div>
      <div className="num mt-1 text-[15px]">{value}</div>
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
