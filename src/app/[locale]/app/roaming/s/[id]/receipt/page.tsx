// Экран 7 единого ТЗ — итог и чек роуминговой зарядки, с печатью и спором о
// сумме.
//
// Чека нет, пока не пришла итоговая запись оператора: до неё списывать не с
// чего и писать нечего, и экран говорит именно это, а не показывает пустой
// бланк.

import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { readDriverReceipt } from "@/lib/emsp/driver-sessions";
import { buildReceiptView } from "@/lib/emsp/receipt-view";
import { Screen } from "@/components/mobile/screen";
import { RoamingReceiptSheet } from "@/components/receipts/roaming-receipt-sheet";
import { RoamingDisputeForm } from "@/components/mobile/roaming-dispute";

export const dynamic = "force-dynamic";

export default async function RoamingReceiptScreen({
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

  const t = await getTranslations("appRoaming");
  const sources = await readDriverReceipt(session.user.id, id);

  if (!sources) {
    // Сеанс может быть свой, но без итога; а может быть чужой — тогда 404.
    const own = await prisma.roamingSession.findFirst({
      where: { id, userId: session.user.id },
      select: { id: true },
    });
    if (!own) notFound();
    return (
      <Screen title={t("receiptTitle")} back={`/${locale}/app/roaming/s/${id}`}>
        <p className="mt-4 text-[13px] leading-snug text-muted" data-testid="roaming-no-receipt">
          {t("noReceipt")}
        </p>
      </Screen>
    );
  }

  const view = buildReceiptView(sources);
  const dispute = await prisma.roamingDispute.findUnique({
    where: { sessionRowId: id },
    select: { status: true },
  });

  return (
    <Screen title={t("receiptTitle")} back={`/${locale}/app/roaming/history`}>
      <RoamingReceiptSheet
        view={view}
        locale={locale}
        station={{
          name: sources.row.locationName ?? sources.row.evseId,
          address: sources.row.locationAddress,
        }}
      />

      <Link
        href={`/${locale}/app/roaming/s/${id}/receipt/print`}
        className="mt-5 block rounded-xl border border-hairline px-4 py-3 text-center text-[15px]"
      >
        {t("print")}
      </Link>

      {dispute ? (
        <p className="mt-4 text-[13px] text-muted" data-testid="roaming-dispute-status">
          {t(`disputeStatus.${dispute.status}`)}
        </p>
      ) : (
        <RoamingDisputeForm
          sessionId={id}
          labels={{
            dispute: t("dispute"),
            comment: t("disputeComment"),
            submit: t("dispute"),
            sent: t("disputeSent", { number: view.cdrId }),
            failures: {
              NOT_FOUND: t("unknownEvse"),
              NO_CDR: t("noReceipt"),
            },
            failureFallback: t("closed"),
          }}
        />
      )}
    </Screen>
  );
}
