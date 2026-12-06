// §51 — жалоба на пункт. Плитка «Жалоба на пункт» с макета 2026-12-06 не
// может вести прямо в форму: форма живёт у пункта (`/c/<id>/report`), и
// жалоба без пункта — это жалоба ни на что. Поэтому экран-посредник: он
// спрашивает, где человек заряжался, и ведёт в форму того пункта.
//
// Список — сеансы зарядки этого человека, новые сверху, каждый пункт один
// раз. Если сеансов не было, остаётся карта: пункт можно выбрать и на ней.

import Link from "next/link";
import { redirect } from "next/navigation";
import { setRequestLocale, getTranslations } from "next-intl/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { Screen } from "@/components/mobile/screen";
import { ACTION_TILE_CLASS } from "@/components/mobile/mobile-board";

export const dynamic = "force-dynamic";

/** Сколько пунктов помнить: жалуются на недавнее. */
const SHOWN = 8;

export default async function ComplaintScreen({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);

  const session = await auth();
  if (!session?.user) {
    redirect(`/${locale}/login?callbackUrl=/${locale}/app/complaint`);
  }

  const t = await getTranslations("app.complaint");

  const sessions = await prisma.chargeSession.findMany({
    where: { userId: session.user.id },
    orderBy: { createdAt: "desc" },
    take: 40,
    select: {
      createdAt: true,
      point: { select: { id: true, name: true, city: true } },
    },
  });

  // Один пункт — одна строка: за месяц на одной и той же зарядке бывает
  // десяток сеансов, и десять одинаковых строк не помогают выбрать.
  const seen = new Set<string>();
  const points = sessions
    .filter((s) => {
      if (seen.has(s.point.id)) return false;
      seen.add(s.point.id);
      return true;
    })
    .slice(0, SHOWN);

  return (
    <Screen title={t("title")} back={`/${locale}/app/charge`}>
      <p className="mt-1 text-[12.5px] text-muted">{t("pick")}</p>

      {points.length === 0 ? (
        <p className="mt-5 text-[14px] text-muted" data-testid="complaint-empty">
          {t("empty")}
        </p>
      ) : (
        <ul
          className="mt-4 divide-y divide-hairline rounded-2xl border border-hairline bg-card"
          data-testid="complaint-points"
        >
          {points.map((p) => (
            <li key={p.point.id}>
              <Link
                href={`/${locale}/c/${p.point.id}/report`}
                prefetch={false}
                data-point={p.point.id}
                className="flex items-center justify-between gap-3 px-4 py-3"
              >
                <span className="min-w-0">
                  <span className="block truncate text-[14px]">
                    {p.point.name}
                  </span>
                  <span className="block truncate text-[12px] text-muted">
                    {p.point.city}
                  </span>
                </span>
                <span className="num shrink-0 text-[12px] text-muted">
                  {p.createdAt.toISOString().slice(0, 10)}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}

      <Link
        href={`/${locale}/app/map`}
        prefetch={false}
        className={`${ACTION_TILE_CLASS} mt-5 w-full`}
        data-testid="complaint-on-map"
      >
        {t("onMap")}
      </Link>
    </Screen>
  );
}
