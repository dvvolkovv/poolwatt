// Экраны 1 и 2 единого ТЗ — карта станций партнёров и фильтры к ней.
//
// Раньше здесь стояла заглушка «скоро». Станции приходят из каталога роуминга,
// который наполняет адаптер хаба; пока договора с хабом нет, каталог пуст, и
// экран честно говорит, чего он ждёт, а не рисует выдуманную станцию.

import Link from "next/link";
import { redirect } from "next/navigation";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { auth } from "@/lib/auth";
import { hubRoamingOpen, plwtHoldsOpen } from "@/lib/exchange/gates";
import { parseDriverFilters } from "@/lib/emsp/driver-filters";
import { readRoamingMap } from "@/lib/emsp/driver-catalogue";
import { RoamingMap } from "@/components/mobile/roaming-map";

export const dynamic = "force-dynamic";

/**
 * Прямоугольник первого кадра. Карта всё равно перезапросит станции по своему
 * видимому полю, но первый кадр приходит с сервера: пустая карта, которая
 * заполняется через секунду, выглядит как поломка.
 */
const FIRST_FRAME = { minLng: 16.6, minLat: 47.9, maxLng: 17.6, maxLat: 48.4 };

type Props = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function RoamingMapScreen({ params, searchParams }: Props) {
  const { locale } = await params;
  const sp = await searchParams;
  setRequestLocale(locale);

  const session = await auth();
  if (!session?.user) {
    redirect(`/${locale}/login?callbackUrl=/${locale}/app/roaming`);
  }

  const t = await getTranslations("appRoaming");

  const filters = parseDriverFilters(
    new URLSearchParams(
      Object.entries(sp).flatMap(([k, v]) =>
        typeof v === "string" ? ([[k, v]] as [string, string][]) : [],
      ),
    ),
  );

  const closed = !hubRoamingOpen();
  const locations = await readRoamingMap({ bbox: FIRST_FRAME, filters });

  const labels = {
    filters: t("filters"),
    apply: t("apply"),
    reset: t("reset"),
    connector: t("connector"),
    power: t("power"),
    powerFrom: t("powerFrom"),
    powerTo: t("powerTo"),
    freeOnly: t("freeOnly"),
    operator: t("operator"),
    payPlwt: t("payPlwt"),
    payPlwtClosed: t("payPlwtClosed"),
    empty: t("empty"),
    loading: t("loading"),
    found: t("found"),
    closed: t("closed"),
    locate: t("locate"),
    updatedAgo: t("updatedAgo", { minutes: "{minutes}" }),
  };

  return (
    <div className="flex h-[100dvh] flex-col px-0 pt-[max(0.5rem,env(safe-area-inset-top))]">
      <header className="shrink-0 px-4">
        <div className="flex h-12 items-center gap-3">
          <Link
            href={`/${locale}/app/charge`}
            aria-label={t("mapTitle")}
            className="-ml-1 px-1 text-[20px] leading-none text-muted"
          >
            ‹
          </Link>
          <h1 className="text-[20px] font-semibold tracking-[-0.01em]">{t("mapTitle")}</h1>
        </div>
        <div className="flex gap-2 pb-2 text-[13px]">
          <Link
            href={`/${locale}/app/roaming/scan`}
            className="rounded-full border border-hairline px-3 py-1.5"
          >
            {t("scanTitle")}
          </Link>
          <Link
            href={`/${locale}/app/roaming/history`}
            className="rounded-full border border-hairline px-3 py-1.5"
          >
            {t("historyTitle")}
          </Link>
        </div>
        {closed && (
          <p
            className="mb-2 rounded-lg border border-hairline px-3 py-2 text-[12px] leading-snug text-muted"
            data-testid="roaming-closed"
          >
            {t("closed")} {t("closedHint")}
          </p>
        )}
      </header>
      <div className="min-h-0 flex-1 pb-20">
        <RoamingMap
          locale={locale}
          initialFilters={filters}
          initialLocations={locations}
          closed={closed}
          plwtOpen={plwtHoldsOpen()}
          labels={labels}
        />
      </div>
    </div>
  );
}
