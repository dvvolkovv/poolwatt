// §22.2 «Главный экран» и §22.3 «Кошелёк» — один экран.
//
// Макет, принятый владельцем 2026-12-06: кошелёк переехал сюда. Вкладкой он
// был лишним — главный экран показывал ту же крупную цифру и ту же цену зоны,
// а всё, чем кошелёк отличался (покупка впрок, подарки, история), стоило
// лишнего нажатия. Теперь порядок экрана такой, как человек его читает:
// сколько у меня, где купить ещё, что на рынках, что с подарками и чеками, и
// что происходило.
//
// Считает экран теми же читателями, что кабинет на мониторе: ни одной своей
// выборки.

import Link from "next/link";
import { setRequestLocale, getTranslations } from "next-intl/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { num } from "@/lib/exchange/decimal";
import { roundMoney, roundPrice } from "@/lib/exchange/precision";
import { readShellContext } from "@/lib/mobile/shell-context";
import { walletChannel } from "@/lib/exchange/realtime";
import { quoteMarketOrder } from "@/lib/exchange/order-service";
import {
  ALL_HISTORY_KINDS,
  readPurchaseStats,
  readWalletHistory,
} from "@/lib/exchange/wallet-history";
import {
  HISTORY_FILTERS,
  kindsForFilter,
  parseHistoryFilter,
  type HistoryFilter,
} from "@/lib/mobile/history-filter";
import { DEST_GLYPH, destHref } from "@/lib/mobile/boards";
import { AppHeader } from "@/components/mobile/app-header";
import { TabScreen, SectionLabel } from "@/components/mobile/screen";
import { MobileBalance } from "@/components/mobile/mobile-balance";
import { BuySheet } from "@/components/mobile/buy-sheet";
import { HistoryList } from "@/components/mobile/history-list";
import { ZoneStrip } from "@/components/mobile/zone-strip";
import { MobileTile, ACTION_TILE_CLASS } from "@/components/mobile/mobile-board";
import { accentStyle, DEFAULT_TILE_ACCENT } from "@/lib/cabinet/accents";

export const dynamic = "force-dynamic";

/** §22.3 — суммы, которые покупаются одним нажатием (US-07). */
const QUICK_AMOUNTS = [10, 50, 100];

export default async function MobileHome({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ kind?: string }>;
}) {
  const { locale } = await params;
  const { kind } = await searchParams;
  setRequestLocale(locale);

  const t = await getTranslations("app.home");
  const tWallet = await getTranslations("app.wallet");
  const th = await getTranslations("app.history");

  const session = await auth();
  const root = `/${locale}/app`;

  const zoneRows = await prisma.gridZone.findMany({ orderBy: { code: "asc" } });
  const zoneQuotes = zoneRows.map((z) => ({
    code: z.code,
    name: z.name,
    currency: z.currency,
    spot: z.spotPrice == null ? null : roundPrice(num(z.spotPrice)),
    // Время, когда цену поставили, — подпись под ней. Готовая строка, а не
    // дата: зонная полоса не знает языка.
    updated: z.spotPriceAt
      ? t("updatedAt", { time: z.spotPriceAt.toISOString().slice(11, 16) })
      : null,
  }));

  if (!session?.user) {
    return (
      <TabScreen
        header={<AppHeader locale={locale} username={null} status="GUEST" />}
        title={t("guestTitle")}
        subtitle={t("guestBody")}
      >
        {/* Плитки, содержимое по центру — правило владельца 2026-12-02. */}
        <div className="mt-5 grid grid-cols-2 gap-2.5">
          <Link
            href={`/${locale}/register`}
            className={`${ACTION_TILE_CLASS} bg-accent text-accent-foreground`}
          >
            {t("signUp")}
          </Link>
          <Link
            href={`/${locale}/login?callbackUrl=${root}`}
            className={ACTION_TILE_CLASS}
          >
            {t("signIn")}
          </Link>
        </div>

        {/* §20 обещает гостю цены — и они здесь, без всякого входа. */}
        <SectionLabel aside={t("marketsHint")}>{t("markets")}</SectionLabel>
        <ZoneStrip zones={zoneQuotes} locale={locale} />
      </TabScreen>
    );
  }

  const userId = session.user.id;
  const filter = parseHistoryFilter(kind);

  const [ctx, purchases, history] = await Promise.all([
    readShellContext(userId),
    readPurchaseStats(userId),
    readWalletHistory(userId, { kinds: kindsForFilter(filter) }),
  ]);

  // Зона по умолчанию — та, где у человека больше всего кВт·ч.
  const defaultZone =
    (ctx.primary
      ? zoneRows.find((z) => z.id === ctx.primary?.zoneId)
      : undefined) ?? zoneRows[0];

  // US-07 «в один клик» — цена каждой суммы считается по живой книге до того,
  // как человек нажмёт. Зона, в книге которой объёма не хватает, вместо цены
  // говорит «нет в продаже» (§16.7).
  const quotes = await Promise.all(
    zoneRows.flatMap((zone) =>
      QUICK_AMOUNTS.map(async (amountKwh) => {
        const quote = await quoteMarketOrder(zone.id, "BUY", amountKwh);
        return {
          zoneId: zone.id,
          amountKwh,
          estimate: quote.unavailableKwh > 0 ? null : roundMoney(quote.notional),
        };
      }),
    ),
  );

  const lastReceipt = history.find((e) => e.receiptId != null) ?? null;

  const chips = Object.fromEntries(
    HISTORY_FILTERS.map((f) => [f, th(f)]),
  ) as Record<HistoryFilter, string>;
  const kinds = Object.fromEntries(
    ALL_HISTORY_KINDS.map((k) => [`kind${k}`, th(`kind${k}`)]),
  );

  return (
    <TabScreen
      header={
        <AppHeader
          locale={locale}
          username={session.user.username ?? null}
          status={ctx.status}
          unread={ctx.counts.unreadChat + ctx.counts.workOrders}
        />
      }
    >
      <MobileBalance
        initial={ctx.wallets}
        channel={walletChannel(userId)}
        detail
        labels={{
          money: t("money"),
          reserved: tWallet("reserved"),
          available: tWallet("available"),
          live: tWallet("live"),
          offline: tWallet("offline"),
          empty: tWallet("noWallet"),
        }}
      />

      <SectionLabel
        aside={
          defaultZone ? t("buyAheadZone", { zone: defaultZone.code }) : undefined
        }
      >
        {tWallet("buyAhead")}
      </SectionLabel>
      {defaultZone && (
        <BuySheet
          zones={zoneRows.map((z) => ({
            id: z.id,
            code: z.code,
            currency: z.currency,
          }))}
          defaultZoneId={defaultZone.id}
          quotes={quotes}
          labels={{
            amount: tWallet("amount"),
            limitPrice: tWallet("limitPrice"),
            buy: tWallet("buy"),
            otherAmount: tWallet("otherAmount"),
            noLiquidity: tWallet("noLiquidity"),
          }}
        />
      )}

      <div className="mt-4 rounded-2xl border border-hairline bg-card px-4 py-3">
        <div className="flex items-baseline justify-between">
          <span className="text-[13px] text-muted">{tWallet("avgPrice")}</span>
          <span className="num text-[15px]" data-testid="avg-price">
            {purchases.avgPrice == null ? "—" : purchases.avgPrice.toFixed(4)}
          </span>
        </div>
        <div className="mt-2 flex items-baseline justify-between">
          <span className="text-[13px] text-muted">{tWallet("boughtKwh")}</span>
          <span className="num text-[15px]">
            {purchases.boughtKwh.toFixed(3)} kWh
          </span>
        </div>
      </div>

      <SectionLabel aside={t("marketsHint")}>{t("markets")}</SectionLabel>
      <ZoneStrip
        zones={zoneQuotes}
        locale={locale}
        activeCode={ctx.primary?.zoneCode ?? null}
      />

      <SectionLabel>{t("giftsAndReceipts")}</SectionLabel>
      <div
        style={accentStyle(DEFAULT_TILE_ACCENT)}
        className="grid grid-cols-2 gap-2.5"
      >
        <MobileTile
          href={`${root}/gifts`}
          label={t("gifts")}
          glyph="❖"
          note={
            ctx.counts.gifts > 0
              ? t("giftsActive", { count: ctx.counts.gifts })
              : t("giftsNone")
          }
          section="gifts"
          testId="tile-gifts"
        />
        <MobileTile
          href={destHref(locale, "receipts") ?? `${root}?kind=charge`}
          label={t("receipts")}
          glyph={DEST_GLYPH.receipts}
          note={
            lastReceipt
              ? t("receiptsLast", {
                  date: lastReceipt.at.toISOString().slice(0, 10),
                })
              : t("receiptsNone")
          }
          section="receipts"
          testId="tile-receipts"
        />
      </div>

      <SectionLabel>{th("title")}</SectionLabel>
      <HistoryList
        entries={history}
        filter={filter}
        basePath={root}
        receiptPath={(id) => `${root}/wallet/receipts/${id}`}
        labels={{ empty: th("empty"), chips, kinds }}
      />
    </TabScreen>
  );
}
