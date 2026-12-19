// §22.9 «Зарядка и навигатор» — вкладка, с которой водитель начинает зарядку.
//
// Живой сеанс вытесняет всё остальное: человек стоит у станции и смотрит на
// одну цифру. Нет сеанса — QR, код руками и что рядом.

import Link from "next/link";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import {
  readActiveSession,
  readJustFinishedSession,
  readLastTick,
} from "@/lib/exchange/charge-session";
import { walletChannel } from "@/lib/exchange/realtime";
import { readShellContext } from "@/lib/mobile/shell-context";
import { chargeTiles, DEST_GLYPH, destHref } from "@/lib/mobile/boards";
import { accentStyle, DEFAULT_TILE_ACCENT } from "@/lib/cabinet/accents";
import { AppHeader } from "@/components/mobile/app-header";
import { TabScreen, SectionLabel } from "@/components/mobile/screen";
import { ChargeLive } from "@/components/mobile/charge-live";
import { ChargeEntry } from "@/components/mobile/charge-entry";
import {
  ACTION_TILE_CLASS,
  MobileTile,
} from "@/components/mobile/mobile-board";
import { ClosedTile } from "@/components/cabinet/tile";

export const dynamic = "force-dynamic";

export default async function ChargeScreen({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations("app.charge");
  const tMap = await getTranslations("app.map");
  const tRoute = await getTranslations("route");
  const tDest = await getTranslations("app.dest");
  const tClosed = await getTranslations("app.destClosed");

  const session = await auth();
  const userId = session?.user?.id ?? null;
  const ctx = userId ? await readShellContext(userId) : null;
  const active = userId ? await readActiveSession(userId) : null;
  const tick = active ? await readLastTick(active.id) : null;
  const finished = userId && !active ? await readJustFinishedSession(userId) : null;
  const receiptId = finished?.paymentId
    ? ((
        await prisma.receipt.findUnique({
          where: { paymentId: finished.paymentId },
          select: { id: true },
        })
      )?.id ?? null)
    : null;

  const entryLabels = {
    scan: t("scan"),
    scanHint: t("scanHint"),
    manualShort: t("manualShort"),
    manualDigits: t("manualDigits"),
    scanning: t("scanning"),
    manual: t("manual"),
    manualHint: t("manualHint"),
    submit: t("submit"),
    denied: t("denied"),
    notOurs: t("notOurs"),
  };

  // §27 — список ближайших станций. Слова те же, что на карте: это один
  // набор станций в двух видах, и называться они должны одинаково.
  const listLabels = {
    nearby: t("nearby"),
    loading: tMap("loading"),
    empty: tMap("empty"),
    locate: tMap("locate"),
    locateDenied: tMap("locateDenied"),
    charge: tMap("charge"),
    details: tMap("details"),
    claim: tMap("claim"),
    freeOf: tMap("freeOf"),
    priceTokens: tMap("priceTokens"),
    crypto: tMap("payMethod.CRYPTO"),
    foreignPin: tMap("foreignPin"),
    km: tMap("km"),
    pointType: {
      CHARGING_STATION: tMap("pointType.CHARGING_STATION"),
      POWERBANK: tMap("pointType.POWERBANK"),
      GENERATION: tMap("pointType.GENERATION"),
      MIXED: tMap("pointType.MIXED"),
    },
    availability: {
      FREE: tMap("availability.FREE"),
      BUSY: tMap("availability.BUSY"),
      OUT_OF_SERVICE: tMap("availability.OUT_OF_SERVICE"),
      BOOKED: tMap("availability.BOOKED"),
      UNKNOWN: tMap("availability.UNKNOWN"),
    },
  };

  const routeLabels = {
    route: tRoute("route"),
    openIn: tRoute("openIn"),
    system: tRoute("system"),
    google: tRoute("google"),
    apple: tRoute("apple"),
    waze: tRoute("waze"),
    walk: tRoute("walk"),
    cancel: tRoute("cancel"),
  };

  const switchLabels = { list: tMap("viewList"), map: tMap("viewMap") };

  // §27, §32, §34 — доска «найти»: карта, маршрут, брони, избранное, роуминг
  // и жалоба. Цифры под плитками — те же, что в кабинете на мониторе.
  const tiles = chargeTiles(
    ctx ?? {
      signedIn: false,
      hasAsset: false,
      isCoopMember: false,
      isStaff: false,
      isOperator: false,
    },
  );
  const tileValue = (key: string): string | null => {
    if (!ctx) return null;
    if (key === "bookings")
      return ctx.counts.bookings > 0 ? String(ctx.counts.bookings) : null;
    if (key === "favorites")
      return ctx.counts.favorites > 0 ? String(ctx.counts.favorites) : null;
    return null;
  };

  const board = (
    <div
      style={accentStyle(DEFAULT_TILE_ACCENT)}
      className="grid grid-cols-2 gap-2.5"
      data-testid="charge-board"
    >
      {tiles.map((tile) => {
        const href = destHref(locale, tile.key);
        if (!href) return null;
        // Закрытая возможность остаётся плиткой и подписывает, чего ждёт —
        // то же правило макета, что на доске профиля. Роуминг (этап 1) ждёт
        // договора с хабом, и обещать водителю чужие станции нельзя.
        if (tile.gated) {
          return (
            <ClosedTile
              key={tile.key}
              label={tDest(tile.key)}
              glyph={DEST_GLYPH[tile.key]}
              hint={tClosed(tile.key)}
              testId={`tile-${tile.key}`}
            />
          );
        }
        return (
          <MobileTile
            key={tile.key}
            href={href}
            label={tDest(tile.key)}
            glyph={DEST_GLYPH[tile.key]}
            value={tileValue(tile.key)}
            section={tile.key}
            testId={`tile-${tile.key}`}
          />
        );
      })}
    </div>
  );

  return (
    <TabScreen
      header={
        <AppHeader
          locale={locale}
          username={session?.user?.username ?? null}
          status={ctx?.status ?? "GUEST"}
          unread={
            ctx ? ctx.counts.unreadChat + ctx.counts.workOrders : 0
          }
        />
      }
      title={t("title")}
    >
      {active && userId ? (
        <ChargeLive
          locale={locale}
          initial={{
            id: active.id,
            status: active.status,
            pointId: active.pointId,
            pointName: active.pointName,
            pointAddress: active.pointAddress,
            connectorType: active.connectorType,
            connectorPowerKw: active.connectorPowerKw,
            plannedKwh: active.plannedKwh,
            deliveredKwh: active.deliveredKwh,
            currency: active.currency,
            startedAt: active.startedAt ? active.startedAt.toISOString() : null,
            paymentId: active.paymentId,
          }}
          initialPowerKw={tick?.powerKw ?? null}
          // Цена из согласованного расчёта, а не из прайса пункта: водитель
          // согласился именно на неё (§54).
          pricePerKwh={
            active.quote && active.quote.deliverableKwh > 0
              ? active.quote.total / active.quote.deliverableKwh
              : 0
          }
          channel={walletChannel(userId)}
          labels={{
            live: t("live"),
            delivered: t("delivered"),
            power: t("power"),
            elapsed: t("elapsed"),
            cost: t("cost"),
            waiting: t("waiting"),
            stop: t("stop"),
            stopHint: t("stopHint"),
            untilLimit: t("untilLimit"),
            limit: t("limit"),
            report: t("report"),
            done: t("done"),
          }}
        />
      ) : (
        <>
          {finished && (
            <section
              className="mt-2 rounded-lg border border-hairline bg-card px-4 py-3"
              data-testid="charge-finished"
            >
              <div className="text-[12px] uppercase tracking-[0.16em] text-muted">
                {t("done")}
              </div>
              <div className="mt-1 flex items-baseline justify-between">
                <span className="text-[15px]">{finished.pointName}</span>
                <span className="num text-[18px]">
                  {finished.deliveredKwh.toFixed(3)} kWh
                </span>
              </div>
              {receiptId && (
                <Link
                  href={`/${locale}/app/wallet/receipts/${receiptId}`}
                  className={`${ACTION_TILE_CLASS} mt-3 w-full`}
                  data-testid="charge-receipt-link"
                >
                  {t("receipt")}
                </Link>
              )}
            </section>
          )}
          {/* §20 — гостю видны пункты и цены; войти его попросит экран
              расчёта, а не пустая вкладка. */}
          <ChargeEntry
            locale={locale}
            labels={entryLabels}
            listLabels={listLabels}
            routeLabels={routeLabels}
            switchLabels={switchLabels}
            board={board}
            boardLabel={<SectionLabel>{t("find")}</SectionLabel>}
            nearbyLabel={<SectionLabel>{t("nearbyNow")}</SectionLabel>}
          />
          {!userId && (
            <Link
              href={`/${locale}/login?callbackUrl=/${locale}/app/charge`}
              className={`${ACTION_TILE_CLASS} mt-8 w-full`}
            >
              {t("signIn")}
            </Link>
          )}
        </>
      )}
    </TabScreen>
  );
}
