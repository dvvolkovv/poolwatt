// §22.2 "Главный экран" — balance big, money under it, the §20 badge, the
// price in the zone. US-17 asks for a balance that updates by itself; M2
// attaches the wallet socket, M1 shows the figure the server read and leaves
// it in localStorage for the offline screen.
//
// Что изменилось 2026-12-02: четыре быстрые кнопки §22.2 с этого экрана
// убраны. Владелец прошёл телефон и сказал, что в кабинете всё повторяется —
// так и было: «Купить» вела в кошелёк, который и так вкладка нижней панели,
// «Зарядиться» — на вкладку зарядки, «Перевести» и «Пополнить» — на разделы,
// которые стоят плитками в хабе «Моё». Четыре кнопки, ни одного своего
// адреса. Быстрый доступ §22.2 даёт нижняя панель: кошелёк и зарядка в один
// палец с любого экрана, остальное — доска плиток хаба.

import Link from "next/link";
import { setRequestLocale, getTranslations } from "next-intl/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { num } from "@/lib/exchange/decimal";
import { roundPrice } from "@/lib/exchange/precision";
import { readShellContext } from "@/lib/mobile/shell-context";
import { walletChannel } from "@/lib/exchange/realtime";
import { MobileBalance } from "@/components/mobile/mobile-balance";
import { ACTION_TILE_CLASS } from "@/components/mobile/mobile-board";

export const dynamic = "force-dynamic";

export default async function MobileHome({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const t = await getTranslations("app.home");
  const tStatus = await getTranslations("app.status");
  const tWallet = await getTranslations("app.wallet");

  const session = await auth();
  const root = `/${locale}/app`;

  if (!session?.user) {
    return (
      <div className="px-4 pt-[max(2rem,env(safe-area-inset-top))] pb-28">
        <h1 className="text-[26px] font-semibold tracking-[-0.02em]">
          {t("guestTitle")}
        </h1>
        <p className="text-[14px] text-muted mt-2">{t("guestBody")}</p>
        {/* Плитки, содержимое по центру — правило владельца 2026-12-02. */}
        <div className="mt-6 grid grid-cols-2 gap-2">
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
      </div>
    );
  }

  const ctx = await readShellContext(session.user.id);
  const zoneCode = ctx.primary?.zoneCode ?? null;
  const zone = zoneCode
    ? await prisma.gridZone.findUnique({
        where: { code: zoneCode },
        select: { code: true, currency: true, spotPrice: true },
      })
    : null;
  const spot = zone?.spotPrice != null ? roundPrice(num(zone.spotPrice)) : null;

  return (
    <div className="px-4 pt-[max(1.5rem,env(safe-area-inset-top))] pb-28">
      <div className="flex items-center justify-between">
        <span
          data-testid="status-badge"
          className="text-[10px] uppercase tracking-[0.18em] text-accent
                     border border-accent/40 rounded-sm px-2 py-0.5"
        >
          {tStatus(ctx.status)}
        </span>
        <Link href={`${root}/profile`} className="text-[13px] text-muted">
          @{session.user.username}
        </Link>
      </div>

      <MobileBalance
        initial={ctx.wallets}
        channel={walletChannel(session.user.id)}
        labels={{
          money: t("money"),
          reserved: tWallet("reserved"),
          available: tWallet("available"),
          live: tWallet("live"),
          offline: tWallet("offline"),
          empty: tWallet("noWallet"),
        }}
      />

      {spot != null && zone && (
        <div className="mt-5 rounded-lg bg-card border border-hairline px-4 py-3">
          <div className="text-[11px] uppercase tracking-[0.18em] text-muted">
            {t("zonePrice", { zone: zone.code })}
          </div>
          <div className="num text-[20px] mt-1">
            {spot.toFixed(4)} {zone.currency}/kWh
          </div>
        </div>
      )}
    </div>
  );
}
