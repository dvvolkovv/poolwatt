"use server";

// Страница настроек аккаунта — тонкие обёртки над `src/lib/account/settings-service.ts`.
//
// Правила (какой пароль годится, чей адрес почты можно взять, что гасится при
// смене пароля) живут в сервисе: ту же дверь открывают методы `/v1/me/*`, и
// двух версий одного правила быть не должно.

import { revalidatePath } from "next/cache";
import { auth, signOut } from "@/lib/auth";
import { SUPPORTED_LOCALES } from "@/lib/locales";
import {
  SettingsError,
  changePassword,
  deleteOwnAccount,
  requestEmailChange,
  setFirstPassword,
  unlinkTalerId,
  updatePreferences,
  updateProfile,
  updateReceiptDelivery,
} from "@/lib/account/settings-service";

export type FieldError = { fieldErrors?: Record<string, string>; formError?: string; ok?: boolean };

/** Ошибка сервиса — либо под своим полем, либо общей строкой формы. */
function asFieldError(err: unknown): FieldError {
  if (err instanceof SettingsError) {
    return err.field ? { fieldErrors: { [err.field]: err.message } } : { formError: err.message };
  }
  return { formError: err instanceof Error ? err.message : "Не удалось сохранить" };
}

async function currentUserId(): Promise<string | null> {
  const session = await auth();
  return session?.user?.id ?? null;
}

const SETTINGS_PAGE = "/[locale]/me/settings";

// ─── Email ────────────────────────────────────────────────────────────────

export async function addOrChangeEmailAction(
  _prev: FieldError,
  formData: FormData,
): Promise<FieldError> {
  const userId = await currentUserId();
  if (!userId) return { formError: "Не авторизован" };

  try {
    await requestEmailChange(userId, {
      email: String(formData.get("email") ?? ""),
      locale: String(formData.get("locale") ?? ""),
    });
    return { ok: true };
  } catch (err) {
    return asFieldError(err);
  }
}

// ─── Password ─────────────────────────────────────────────────────────────

export async function changePasswordAction(
  _prev: FieldError,
  formData: FormData,
): Promise<FieldError> {
  const userId = await currentUserId();
  if (!userId) return { formError: "Не авторизован" };

  try {
    await changePassword(userId, {
      currentPassword: String(formData.get("currentPassword") ?? ""),
      newPassword: String(formData.get("newPassword") ?? ""),
    });
    return { ok: true };
  } catch (err) {
    return asFieldError(err);
  }
}

export async function setPasswordAction(
  _prev: FieldError,
  formData: FormData,
): Promise<FieldError> {
  const userId = await currentUserId();
  if (!userId) return { formError: "Не авторизован" };

  try {
    await setFirstPassword(userId, String(formData.get("newPassword") ?? ""));
    revalidatePath(SETTINGS_PAGE, "page");
    return { ok: true };
  } catch (err) {
    return asFieldError(err);
  }
}

// ─── Taler ID ─────────────────────────────────────────────────────────────

export async function unlinkTalerIdAction(): Promise<FieldError> {
  const userId = await currentUserId();
  if (!userId) return { formError: "Не авторизован" };

  try {
    await unlinkTalerId(userId);
    revalidatePath(SETTINGS_PAGE, "page");
    return { ok: true };
  } catch (err) {
    return asFieldError(err);
  }
}

// ─── Preferences ──────────────────────────────────────────────────────────

export async function updatePreferencesAction(
  _prev: FieldError,
  formData: FormData,
): Promise<FieldError> {
  const userId = await currentUserId();
  if (!userId) return { formError: "Не авторизован" };

  try {
    await updatePreferences(
      userId,
      {
        locale: String(formData.get("locale") ?? ""),
        currency: String(formData.get("currency") ?? ""),
        theme: String(formData.get("theme") ?? ""),
      },
      SUPPORTED_LOCALES,
    );
    revalidatePath(SETTINGS_PAGE, "page");
    return { ok: true };
  } catch (err) {
    return asFieldError(err);
  }
}

// ─── Receipt delivery (§46) ───────────────────────────────────────────────

/**
 * §46 «Клиент выбирает способ в настройках; по умолчанию только электронный».
 * Снятая галка в отправке формы просто отсутствует, поэтому обе читаются как
 * присутствие — иначе выключить способ было бы нельзя.
 */
export async function updateReceiptDeliveryAction(
  _prev: FieldError,
  formData: FormData,
): Promise<FieldError> {
  const userId = await currentUserId();
  if (!userId) return { formError: "Не авторизован" };

  await updateReceiptDelivery(userId, {
    email: formData.get("receiptEmail") != null,
    push: formData.get("receiptPush") != null,
  });
  revalidatePath(SETTINGS_PAGE, "page");
  return { ok: true };
}

// ─── Phone ────────────────────────────────────────────────────────────────

export async function updatePhoneAction(
  _prev: FieldError,
  formData: FormData,
): Promise<FieldError> {
  const userId = await currentUserId();
  if (!userId) return { formError: "Not authenticated" };

  try {
    await updateProfile(userId, { phone: String(formData.get("phone") ?? "") });
    revalidatePath(SETTINGS_PAGE, "page");
    return { ok: true };
  } catch (err) {
    return asFieldError(err);
  }
}

// ─── Birthday (§42) ───────────────────────────────────────────────────────

export async function updateBirthdayAction(
  _prev: FieldError,
  formData: FormData,
): Promise<FieldError> {
  const userId = await currentUserId();
  if (!userId) return { formError: "Not authenticated" };

  const toNumber = (name: string) => {
    const raw = String(formData.get(name) ?? "").trim();
    return raw === "" ? null : Number(raw);
  };

  try {
    await updateProfile(userId, {
      birthDay: toNumber("birthDay"),
      birthMonth: toNumber("birthMonth"),
    });
    revalidatePath(SETTINGS_PAGE, "page");
    return { ok: true };
  } catch (err) {
    return asFieldError(err);
  }
}

// ─── Name ─────────────────────────────────────────────────────────────────

export async function updateNameAction(
  _prev: FieldError,
  formData: FormData,
): Promise<FieldError> {
  const userId = await currentUserId();
  if (!userId) return { formError: "Не авторизован" };

  try {
    await updateProfile(userId, { name: String(formData.get("name") ?? "") });
    revalidatePath(SETTINGS_PAGE, "page");
    return { ok: true };
  } catch (err) {
    return asFieldError(err);
  }
}

// ─── Delete account ───────────────────────────────────────────────────────

export async function deleteAccountAction(
  _prev: FieldError,
  formData: FormData,
): Promise<FieldError> {
  const userId = await currentUserId();
  if (!userId) return { formError: "Не авторизован" };

  try {
    await deleteOwnAccount(userId, String(formData.get("confirm") ?? ""));
  } catch (err) {
    return asFieldError(err);
  }
  await signOut({ redirect: false });
  return { ok: true };
}
