// Печатный вид чека роуминговой зарядки — он же «PDF» из ТЗ: лист печатается
// браузером, а не собирается отдельной библиотекой. Так напечатанный чек
// гарантированно совпадает с показанным: это один и тот же компонент.

import { notFound, redirect } from "next/navigation";
import { setRequestLocale } from "next-intl/server";
import { auth } from "@/lib/auth";
import { readDriverReceipt } from "@/lib/emsp/driver-sessions";
import { buildReceiptView } from "@/lib/emsp/receipt-view";
import { RoamingReceiptSheet } from "@/components/receipts/roaming-receipt-sheet";
import { AutoPrint } from "@/components/receipts/auto-print";

export const dynamic = "force-dynamic";

export default async function RoamingReceiptPrintPage({
  params,
}: {
  params: Promise<{ locale: string; id: string }>;
}) {
  const { locale, id } = await params;
  setRequestLocale(locale);

  const session = await auth();
  if (!session?.user) {
    redirect(`/${locale}/login?callbackUrl=/${locale}/app/roaming/s/${id}/receipt/print`);
  }

  const sources = await readDriverReceipt(session.user.id, id);
  if (!sources) notFound();

  return (
    <div className="px-6 py-6" data-testid="roaming-receipt-print">
      <AutoPrint />
      <RoamingReceiptSheet
        view={buildReceiptView(sources)}
        locale={locale}
        station={{
          name: sources.row.locationName ?? sources.row.evseId,
          address: sources.row.locationAddress,
        }}
      />
    </div>
  );
}
