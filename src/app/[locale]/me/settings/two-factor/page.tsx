// §47 «вход с двухфакторной аутентификацией». Открывается плиткой «Вход в два
// шага» с доски аккаунта, и сюда же приходит сотрудник, которого рабочая
// страница отправила включать фактор.

import { setRequestLocale, getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { auth } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { TwoFactorPanel } from "@/components/settings/two-factor-panel";
import { recoveryCodesLeft } from "@/lib/two-factor/two-factor";
import { staffTwoFactorState } from "@/lib/two-factor/staff-gate";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ locale: string }> };

export default async function TwoFactorSettingsPage({ params }: Props) {
  const { locale } = await params;
  setRequestLocale(locale);

  const session = await auth();
  if (!session?.user) {
    redirect(`/${locale}/login?callbackUrl=/${locale}/me/settings/two-factor`);
  }

  const [factor, left, staffState, t] = await Promise.all([
    prisma.userTwoFactor.findUnique({
      where: { userId: session.user.id },
      select: { confirmedAt: true },
    }),
    recoveryCodesLeft(session.user.id),
    staffTwoFactorState(session.user.id),
    getTranslations("settings.twoFactor"),
  ]);

  return (
    <div>
      <h1 className="text-[26px] md:text-[32px] font-bold tracking-[-0.02em] mb-6">
        {t("title")}
      </h1>

      <TwoFactorPanel
        enabled={factor?.confirmedAt != null}
        enabledSince={
          factor?.confirmedAt
            ? new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(
                factor.confirmedAt,
              )
            : null
        }
        recoveryLeft={left}
        staffRequired={staffState === "enrol_required"}
        labels={{
          body: t("body"),
          staffRequired: t("staffRequired"),
          stateOn: t("stateOn", { date: "{date}" }),
          stateOff: t("stateOff"),
          start: t("start"),
          scan: t("scan"),
          secretLabel: t("secretLabel"),
          confirmLabel: t("confirmLabel"),
          confirm: t("confirm"),
          recoveryTitle: t("recoveryTitle"),
          recoveryBody: t("recoveryBody"),
          recoveryLeft: t("recoveryLeft", { count: "{count}" }),
          recoveryReissue: t("recoveryReissue"),
          disable: t("disable"),
          disableConfirm: t("disableConfirm"),
        }}
      />
    </div>
  );
}
