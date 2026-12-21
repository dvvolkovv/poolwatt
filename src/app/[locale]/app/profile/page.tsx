// §22.11 «Профиль и настройки» — доска профиля. Открывается кругом в шапке
// любого экрана; вкладкой нижней панели профиль быть перестал (макет
// 2026-12-06).
//
// Сам экран ничего не решает: что показать, решает `profileGroups`, а цифры
// под плитками приходят из `readShellContext` — теми же запросами, которыми
// их считает кабинет на мониторе.

import Link from "next/link";
import { redirect } from "next/navigation";
import { setRequestLocale, getTranslations } from "next-intl/server";
import { auth } from "@/lib/auth";
import {
  DEST_GLYPH,
  destHref,
  profileGroups,
  type MobileDest,
} from "@/lib/mobile/boards";
import { readShellContext } from "@/lib/mobile/shell-context";
import { accentStyle, DEFAULT_TILE_ACCENT } from "@/lib/cabinet/accents";
import { ClosedTile } from "@/components/cabinet/tile";
import { SignOutTile } from "@/components/cabinet/sign-out-tile";
import { SectionLabel } from "@/components/mobile/screen";
import { MobileTile } from "@/components/mobile/mobile-board";
import { DeviceKeys } from "@/components/mobile/device-key-button";
import { PushNotifications } from "@/components/mobile/push-notifications";

export const dynamic = "force-dynamic";

export default async function ProfileScreen({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);

  const t = await getTranslations("app.tabs");
  const tDest = await getTranslations("app.dest");
  const tClosed = await getTranslations("app.destClosed");
  const tGroup = await getTranslations("app.groups");
  const tStatus = await getTranslations("app.status");
  const tDev = await getTranslations("app.devices");
  const tPush = await getTranslations("app.push");

  const session = await auth();
  if (!session?.user) {
    redirect(`/${locale}/login?callbackUrl=/${locale}/app/profile`);
  }

  const ctx = await readShellContext(session.user.id);
  const groups = profileGroups(ctx);

  /** Цифра под названием плитки, если за ней есть что считать. */
  const value = (key: MobileDest): string | null => {
    const c = ctx.counts;
    switch (key) {
      case "bookings":
        return c.bookings > 0 ? String(c.bookings) : null;
      case "favorites":
        return c.favorites > 0 ? String(c.favorites) : null;
      case "support":
        return c.tickets > 0 ? String(c.tickets) : null;
      case "construction":
        return c.buildRequests > 0 ? String(c.buildRequests) : null;
      case "coop":
        return c.coopShares > 0 ? String(c.coopShares) : null;
      case "work":
        return c.workOrders > 0 ? String(c.workOrders) : null;
      default:
        return null;
    }
  };

  const badge = (key: MobileDest): number | null => {
    if (key === "chat") return ctx.counts.unreadChat;
    if (key === "work") return ctx.counts.workOrders;
    return null;
  };

  return (
    <div className="px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-28">
      {/* Шапка профиля — та же, что на вкладках, но с именем и дорогой назад:
          экран открыт поверх места, а не вместо него. */}
      <header className="flex h-[52px] items-center gap-2.5">
        <Link
          href={`/${locale}/app`}
          aria-label={t("home")}
          className="-ml-1 px-1 text-[21px] leading-none text-muted"
        >
          ‹
        </Link>
        <span
          aria-hidden
          className="grid h-10 w-10 shrink-0 place-items-center rounded-full
                     border border-hairline bg-card-alt text-[17px]
                     font-semibold text-accent"
        >
          {session.user.username?.[0]?.toUpperCase() ?? "☻"}
        </span>
        <span className="min-w-0">
          <span
            className="block truncate text-[14.5px]"
            data-testid="profile-username"
          >
            {session.user.name ?? session.user.username}
          </span>
          <span className="block truncate text-[11.5px] text-muted">
            @{session.user.username}
          </span>
        </span>
        <span
          data-testid="status-badge"
          className="ml-auto shrink-0 rounded-sm border border-accent/40
                     px-[7px] py-[3px] text-[9.5px] uppercase
                     tracking-[0.17em] text-accent"
        >
          {tStatus(ctx.status)}
        </span>
      </header>

      {groups.map((group) => (
        <section key={group.key} data-group={group.key}>
          <SectionLabel>{tGroup(group.key)}</SectionLabel>
          <div
            style={accentStyle(DEFAULT_TILE_ACCENT)}
            className="grid grid-cols-2 gap-2.5"
          >
            {group.tiles.map((tile) => {
              const label = tDest(tile.key);
              const glyph = DEST_GLYPH[tile.key];

              if (tile.gated) {
                return (
                  <ClosedTile
                    key={tile.key}
                    label={label}
                    glyph={glyph}
                    hint={tClosed(tile.key)}
                    testId={`tile-${tile.key}`}
                  />
                );
              }

              if (tile.key === "signOut") {
                return (
                  <SignOutTile
                    key={tile.key}
                    locale={locale}
                    label={label}
                    glyph={glyph}
                  />
                );
              }

              const href = destHref(locale, tile.key);
              if (!href) return null;

              return (
                <MobileTile
                  key={tile.key}
                  href={href}
                  label={label}
                  glyph={glyph}
                  value={value(tile.key)}
                  badge={badge(tile.key)}
                  section={tile.key}
                  testId={`tile-${tile.key}`}
                />
              );
            })}
          </div>
        </section>
      ))}

      {/* §25 — это устройство как подпись операции. Не плитка: кнопка здесь
          меняет состояние самого телефона, а не ведёт в раздел. */}
      <DeviceKeys
        labels={{
          title: tDev("title"),
          link: tDev("link"),
          linking: tDev("linking"),
          linked: tDev("linked"),
          unsupported: tDev("unsupported"),
          none: tDev("none"),
          forget: tDev("forget"),
          lastUsed: tDev("lastUsed"),
          never: tDev("never"),
          why: tDev("why"),
        }}
      />

      {/* §25 — куда слать уведомление. Тоже не плитка: кнопка спрашивает
          разрешение у самого телефона, а не ведёт в раздел. */}
      <PushNotifications
        labels={{
          title: tPush("title"),
          enable: tPush("enable"),
          enabling: tPush("enabling"),
          none: tPush("none"),
          off: tPush("off"),
          added: tPush("added"),
          webOnly: tPush("webOnly"),
          denied: tPush("denied"),
          why: tPush("why"),
        }}
      />
    </div>
  );
}
