"use server";

import { revalidatePath } from "next/cache";
import { getTranslations } from "next-intl/server";
import { auth } from "@/lib/auth";
import { toLocale } from "@/lib/email-i18n";
import {
  beginEnrolment,
  confirmEnrolment,
  disableTwoFactor,
  issueRecoveryCodes,
  verifySecondFactor,
} from "@/lib/two-factor/two-factor";
import { qrSvg } from "@/lib/receipts/receipt-qr";

export type TwoFactorState = {
  /** Показывается, пока включение не подтверждено. */
  secret?: string;
  qr?: string;
  /** Показываются один раз, сразу после включения или перевыпуска. */
  recoveryCodes?: string[];
  error?: string;
  done?: string;
};

async function who() {
  const session = await auth();
  if (!session?.user) throw new Error("not signed in");
  return session.user;
}

export async function startTwoFactorAction(
  _prev: TwoFactorState,
  formData: FormData,
): Promise<TwoFactorState> {
  const user = await who();
  const locale = toLocale(String(formData.get("locale") ?? "en"));
  try {
    const { secret, otpauthUrl } = await beginEnrolment(user.id, user.username);
    return { secret, qr: await qrSvg(otpauthUrl) };
  } catch {
    // Фактор успели включить в другом окне: показывать новый QR нельзя.
    const t = await getTranslations({ locale, namespace: "settings.twoFactor" });
    return { done: t("enabled") };
  }
}

export async function confirmTwoFactorAction(
  prev: TwoFactorState,
  formData: FormData,
): Promise<TwoFactorState> {
  const user = await who();
  const locale = toLocale(String(formData.get("locale") ?? "en"));
  const t = await getTranslations({ locale, namespace: "settings.twoFactor" });
  const code = String(formData.get("code") ?? "").trim();

  try {
    const { recoveryCodes } = await confirmEnrolment(user.id, code);
    revalidatePath(`/${locale}/me/settings/two-factor`);
    return { recoveryCodes, done: t("enabled") };
  } catch {
    // Секрет держим на экране: человек уже завёл его в приложение, и терять
    // его из-за опечатки в коде значило бы заставить начать заново.
    return { ...prev, error: t("confirmWrong") };
  }
}

export async function disableTwoFactorAction(
  _prev: TwoFactorState,
  formData: FormData,
): Promise<TwoFactorState> {
  const user = await who();
  const locale = toLocale(String(formData.get("locale") ?? "en"));
  const t = await getTranslations({ locale, namespace: "settings.twoFactor" });
  const code = String(formData.get("code") ?? "").trim();

  // Выключение — такое же действие, как вход: без кода его может сделать тот,
  // кто сел за открытый ноутбук.
  if (!(await verifySecondFactor(user.id, code))) {
    return { error: t("disableWrong") };
  }
  await disableTwoFactor(user.id);
  revalidatePath(`/${locale}/me/settings/two-factor`);
  return { done: t("disabled") };
}

export async function reissueRecoveryCodesAction(
  _prev: TwoFactorState,
  formData: FormData,
): Promise<TwoFactorState> {
  const user = await who();
  const locale = toLocale(String(formData.get("locale") ?? "en"));
  const t = await getTranslations({ locale, namespace: "settings.twoFactor" });
  const code = String(formData.get("code") ?? "").trim();
  if (!(await verifySecondFactor(user.id, code))) {
    return { error: t("disableWrong") };
  }
  const recoveryCodes = await issueRecoveryCodes(user.id);
  revalidatePath(`/${locale}/me/settings/two-factor`);
  return { recoveryCodes };
}
