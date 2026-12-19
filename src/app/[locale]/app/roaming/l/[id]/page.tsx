// Экран 3 единого ТЗ — карточка чужой станции: адрес, оператор, часы, фото,
// точки и разъёмы с тарифом.
//
// Два правила, которые видны прямо на странице. Первое: **энергию поставляет
// оператор станции, а Poolwatt — посредник**; это требование ТЗ к интерфейсу
// и чекам, и написано оно словами, а не выведено из логотипа. Второе:
// **разъём без тарифа помечен, и старт на нём не предлагается вовсе** — «нет
// тарифа, старт запрещён» из тарифной части ТЗ.

import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { auth } from "@/lib/auth";
import { readRoamingLocation } from "@/lib/emsp/driver-catalogue";
import { Screen } from "@/components/mobile/screen";
import { RouteSheet } from "@/components/route-sheet";

export const dynamic = "force-dynamic";

/** Часы работы хаб присылает структурой OCPI; читаем только то, что понимаем. */
function twentyFourSeven(openingHours: unknown): boolean {
  return (
    typeof openingHours === "object" &&
    openingHours !== null &&
    (openingHours as Record<string, unknown>).twentyfourseven === true
  );
}

export default async function RoamingLocationScreen({
  params,
}: {
  params: Promise<{ locale: string; id: string }>;
}) {
  const { locale, id } = await params;
  setRequestLocale(locale);

  const session = await auth();
  if (!session?.user) {
    redirect(`/${locale}/login?callbackUrl=/${locale}/app/roaming`);
  }

  const location = await readRoamingLocation(id);
  if (!location) notFound();

  const t = await getTranslations("appRoaming");
  const tRoute = await getTranslations("route");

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

  const age = (minutes: number | null) =>
    minutes === null ? t("statusUnknown") : minutes === 0 ? t("updatedJustNow") : t("updatedAgo", { minutes });

  return (
    <Screen title={location.name} back={`/${locale}/app/roaming`}>
      <p className="mt-1 text-[15px] text-muted">
        {[location.address, location.postalCode, location.city].filter(Boolean).join(", ")}
      </p>

      <p className="mt-3 text-[14px]">{t("supplier", { operator: location.operator.name })}</p>
      <p className="mt-1 text-[12px] leading-snug text-muted">{t("intermediary")}</p>

      {twentyFourSeven(location.openingHours) && (
        <p className="mt-3 text-[14px]">{t("openingHours")}: 24/7</p>
      )}

      <div className="mt-4">
        <RouteSheet
          lat={location.lat}
          lng={location.lng}
          name={location.name}
          labels={routeLabels}
        />
      </div>

      {location.photos.length > 0 && (
        <div className="mt-4 flex gap-2 overflow-x-auto">
          {location.photos.map((src) => (
            // Фото приходят от оператора чужими ссылками: next/image им не
            // поможет, домены заранее неизвестны.
            // eslint-disable-next-line @next/next/no-img-element
            <img
              key={src}
              src={src}
              alt=""
              className="h-28 w-40 shrink-0 rounded-lg object-cover"
            />
          ))}
        </div>
      )}

      <h2 className="mt-6 text-[12px] uppercase tracking-[0.16em] text-muted">
        {t("chooseConnector")}
      </h2>

      <ul className="mt-2 space-y-3">
        {location.evses.map((evse) => (
          <li key={evse.id} className="rounded-xl border border-hairline p-3">
            <div className="flex items-baseline justify-between gap-3">
              <span className="num text-[13px] text-muted">{evse.evseId}</span>
              <span className="text-[13px]">{t(`evseStatus.${evse.status}`)}</span>
            </div>
            <p className="mt-0.5 text-[11px] text-muted">{age(evse.freshness.ageMinutes)}</p>

            <ul className="mt-2 space-y-2">
              {evse.connectors.map((connector) => (
                <li key={connector.connectorId} className="flex items-center justify-between gap-3">
                  <span className="text-[14px]">
                    {connector.standard}
                    {connector.maxPowerKw !== null && (
                      <span className="num ml-2 text-muted">
                        {connector.maxPowerKw} {t("kw")}
                      </span>
                    )}
                  </span>
                  {connector.energyPrice ? (
                    <Link
                      href={`/${locale}/app/roaming/start?evse=${encodeURIComponent(evse.evseId)}&connector=${encodeURIComponent(connector.connectorId)}`}
                      className="rounded-lg border border-hairline px-3 py-1.5 text-[13px]"
                    >
                      {t("tariffFrom", {
                        price: `${connector.energyPrice.amount} ${connector.energyPrice.currency}`,
                      })}
                    </Link>
                  ) : (
                    <span className="text-[12px] leading-snug text-muted">{t("noTariff")}</span>
                  )}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </Screen>
  );
}
