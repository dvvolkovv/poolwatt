"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { TAB_HREF, type MobileTab } from "@/lib/mobile/tabs";

/**
 * Знак на вкладке. Только текстовые символы: цветного шрифта emoji на сервере
 * нет, и макет 2026-12-06 держит то же правило.
 */
const GLYPH: Record<MobileTab, string> = {
  home: "⌂",
  charge: "⌁",
  exchange: "⇅",
};

export function TabBar({ tabs, locale }: { tabs: MobileTab[]; locale: string }) {
  const pathname = usePathname() ?? "";
  const t = useTranslations("app.tabs");
  const root = `/${locale}/app`;

  return (
    <nav
      className="fixed bottom-0 inset-x-0 z-40 border-t border-hairline
                 bg-[rgba(12,16,20,0.95)] backdrop-blur-md
                 pb-[env(safe-area-inset-bottom)]"
      aria-label={t("home")}
    >
      <ul className="flex">
        {tabs.map((tab) => {
          const href = `${root}${TAB_HREF[tab]}`;
          const active = tab === "home" ? pathname === root : pathname.startsWith(href);
          return (
            <li key={tab} className="flex-1">
              <Link
                href={href}
                aria-current={active ? "page" : undefined}
                data-tab={tab}
                className={`relative flex flex-col items-center gap-1 py-2.5
                            text-[9.5px] uppercase tracking-[0.13em]
                            transition-colors
                            ${active ? "text-accent" : "text-muted"}`}
              >
                {/* Янтарная черта над знаком — единственный признак того, где
                    человек стоит: подчёркиваний и шевронов макет не держит. */}
                {active && (
                  <span
                    aria-hidden
                    className="absolute top-0 h-0.5 w-6 rounded-sm bg-accent"
                  />
                )}
                <span aria-hidden className="text-[23px] leading-none">
                  {GLYPH[tab]}
                </span>
                {t(tab)}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
