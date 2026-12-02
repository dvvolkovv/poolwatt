// §32.1 — «станции по пути с учётом … введённого запаса хода». Экран хаба
// §22: водитель приходит сюда перед дорогой и бронирует найденное на карточке
// пункта (§32.3, US-30).

import { redirect } from "next/navigation";
import { setRequestLocale, getTranslations } from "next-intl/server";
import { auth } from "@/lib/auth";
import { Screen } from "@/components/mobile/screen";
import { RoutePlanner } from "@/components/mobile/route-planner";

export const dynamic = "force-dynamic";

export default async function RouteScreen({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);

  const session = await auth();
  if (!session?.user) redirect(`/${locale}/login?callbackUrl=/${locale}/app/route`);

  const t = await getTranslations("app.routePlan");

  return (
    <Screen title={t("title")}>
      <RoutePlanner
        locale={locale}
        labels={{
          intro: t("intro"),
          fromLabel: t("fromLabel"),
          fromMine: t("fromMine"),
          fromPlaceholder: t("fromPlaceholder"),
          toLabel: t("toLabel"),
          toPlaceholder: t("toPlaceholder"),
          rangeLabel: t("rangeLabel"),
          rangePlaceholder: t("rangePlaceholder"),
          rangeNote: t("rangeNote"),
          connectorLabel: t("connectorLabel"),
          anyConnector: t("anyConnector"),
          search: t("search"),
          searching: t("searching"),
          noPlace: t("noPlace"),
          noLocation: t("noLocation"),
          failed: t("failed"),
          resultDistance: t("resultDistance", { km: "{km}" }),
          needsStop: t("needsStop"),
          noStopNeeded: t("noStopNeeded"),
          recommended: t("recommended"),
          unreachable: t("unreachable"),
          progress: t("progress", { km: "{km}" }),
          detour: t("detour", { km: "{km}" }),
          none: t("none"),
          open: t("open"),
        }}
      />
    </Screen>
  );
}
