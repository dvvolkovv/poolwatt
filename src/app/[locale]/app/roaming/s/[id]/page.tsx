// Экран 6 единого ТЗ — ход зарядки на чужой станции.
//
// Чужой сеанс отвечает 404, а не «доступ запрещён»: существование чужой
// зарядки — тоже сведения о человеке.

import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { auth } from "@/lib/auth";
import { readDriverSession } from "@/lib/emsp/driver-sessions";
import { buildSessionView } from "@/lib/emsp/session-view";
import { Screen } from "@/components/mobile/screen";
import { RoamingLive } from "@/components/mobile/roaming-live";

export const dynamic = "force-dynamic";

export default async function RoamingSessionScreen({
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

  const row = await readDriverSession(session.user.id, id);
  if (!row) notFound();

  const t = await getTranslations("appRoaming");
  const view = buildSessionView(row, new Date());

  const failures = {
    HUB_CLOSED: t("closed"),
    NOT_FOUND: t("unknownEvse"),
    NOT_LIVE: t("waitingCdr"),
  };

  return (
    <Screen title={t("liveTitle")} back={`/${locale}/app/roaming/history`}>
      <p className="text-[15px]">{row.locationName ?? row.evseId}</p>
      {row.operatorName && (
        <p className="mt-0.5 text-[13px] text-muted">
          {t("supplier", { operator: row.operatorName })}
        </p>
      )}
      <p className="mt-1 text-[13px]">{t(`status.${row.status}`)}</p>

      <RoamingLive
        id={row.id}
        initial={view}
        currency={row.currency}
        labels={{
          delivered: t("delivered"),
          kwh: t("kwh"),
          elapsed: t("elapsed"),
          cost: t("cost"),
          holdUsed: t("holdUsed"),
          holdWarning: t("holdWarning"),
          stop: t("stop"),
          waitingStart: t("waitingStart"),
          waitingCdr: t("waitingCdr"),
          updatedAgo: t("updatedAgo", { minutes: "{minutes}" }),
          failures,
          failureFallback: t("closed"),
        }}
      />

      {row.hasCdr && (
        <Link
          href={`/${locale}/app/roaming/s/${row.id}/receipt`}
          className="mt-5 block rounded-xl border border-hairline px-4 py-3 text-center text-[15px]"
        >
          {t("receiptOpen")}
        </Link>
      )}

      <Link
        href={`/${locale}/app/tickets`}
        className="mt-3 block text-center text-[13px] text-muted"
      >
        {t("support")}
      </Link>
    </Screen>
  );
}
