// Шапка телефона: круг слева — вход в профиль, рядом знак §20.
//
// Макет, принятый владельцем 2026-12-06: «ник из правого верхнего угла убран.
// Круг слева — вход в профиль, красная точка на нём означает непрочитанное в
// нарядах или чате». До этого в правом верхнем углу стоял `@ник` ссылкой, а
// профиль был пятой вкладкой нижней панели.

import Link from "next/link";
import { getTranslations } from "next-intl/server";
import type { UserStatus } from "@/lib/exchange/user-status";

/**
 * Янтарём — обычный счёт, зелёным — тот, кто прошёл проверку компании и
 * объекта (§30.1) или вошёл в кооператив. Проверки личности у нас нет, и
 * зелёного «проверен» из макета без провайдера KYC никто бы не заслужил.
 */
function chipClass(status: UserStatus): string {
  return status === "PROSUMER" || status === "COOP_MEMBER"
    ? "text-green border-green/40"
    : "text-accent border-accent/40";
}

export async function AppHeader({
  locale,
  username,
  status,
  unread = 0,
}: {
  locale: string;
  /** Ник вошедшего, или `null` у гостя. */
  username: string | null;
  status: UserStatus;
  /** Непрочитанное в нарядах и чате команды: красная точка на круге. */
  unread?: number;
}) {
  const t = await getTranslations("app.status");
  const tTabs = await getTranslations("app.tabs");

  const href = username
    ? `/${locale}/app/profile`
    : `/${locale}/login?callbackUrl=/${locale}/app`;

  return (
    <header className="flex h-[52px] items-center gap-2.5">
      <Link
        href={href}
        prefetch={false}
        aria-label={tTabs("profile")}
        data-testid="app-avatar"
        className="relative grid h-10 w-10 shrink-0 place-items-center
                   rounded-full border border-hairline bg-card-alt
                   text-[17px] font-semibold text-accent"
      >
        <span aria-hidden>{username ? username[0]?.toUpperCase() : "☻"}</span>
        {unread > 0 && (
          <span
            aria-hidden
            data-testid="app-avatar-dot"
            className="absolute -right-0.5 -top-0.5 h-3 w-3 rounded-full
                       border-2 border-bg bg-down"
          />
        )}
      </Link>
      <span
        data-testid="status-badge"
        className={`rounded-sm border px-[7px] py-[3px] text-[9.5px]
                    uppercase tracking-[0.17em] ${chipClass(status)}`}
      >
        {t(status)}
      </span>
    </header>
  );
}
