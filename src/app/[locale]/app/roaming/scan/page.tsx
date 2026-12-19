// Экран 4 единого ТЗ — сканирование QR на чужой зарядке, с ручным вводом EVSE
// ID: у станции бывает темно, наклейка бывает мутной, а код под QR напечатан
// словами.

import { redirect } from "next/navigation";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { auth } from "@/lib/auth";
import { hubRoamingOpen } from "@/lib/exchange/gates";
import { Screen } from "@/components/mobile/screen";
import { RoamingScan } from "@/components/mobile/roaming-scan";

export const dynamic = "force-dynamic";

export default async function RoamingScanScreen({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);

  const session = await auth();
  if (!session?.user) {
    redirect(`/${locale}/login?callbackUrl=/${locale}/app/roaming/scan`);
  }

  const t = await getTranslations("appRoaming");
  const tCharge = await getTranslations("app.charge");

  return (
    <Screen title={t("scanTitle")} back={`/${locale}/app/roaming`}>
      <p className="mt-1 text-[13px] leading-snug text-muted">{t("scanHint")}</p>

      {!hubRoamingOpen() && (
        <p
          className="mt-3 rounded-lg border border-hairline px-3 py-2 text-[12px] leading-snug text-muted"
          data-testid="roaming-closed"
        >
          {t("closed")} {t("closedHint")}
        </p>
      )}

      <div className="mt-4">
        <RoamingScan
          locale={locale}
          labels={{
            scan: tCharge("scan"),
            scanning: tCharge("scanning"),
            manual: t("manual"),
            manualHint: t("manualHint"),
            submit: tCharge("submit"),
            denied: tCharge("denied"),
            notOurs: t("badCode"),
            unknownEvse: t("unknownEvse"),
          }}
        />
      </div>
    </Screen>
  );
}
