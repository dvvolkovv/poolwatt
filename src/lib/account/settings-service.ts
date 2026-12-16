// Настройки аккаунта — ТЗ §15, §25, §46, O-7.
//
// До этого прогона все правила страницы настроек жили внутри её серверных
// действий: `/v1` мог их только скопировать, то есть завести вторую версию
// того же правила. Теперь правило здесь, а действие и метод — две дороги к
// нему.
//
// Одно решение принято тут же, а не перенесено: **смена пароля гасит все
// живые токены аккаунта**. Смена по письму так делала с 2026-12-09
// (`password-reset.ts`), а смена руками — нет, и получалось, что
// восстановление доступа закрывает дверь, а осознанная смена оставляет её
// открытой.

import { prisma } from "@/lib/prisma";
import { bumpTokenVersion } from "@/lib/account-state/account-state";
import { hashPassword, verifyPassword } from "@/lib/password";
import { toLocale } from "@/lib/email-i18n";
import { issueEmailVerification, verificationLimitReached } from "@/lib/email-verification";
import { TALERID_PROVIDER_ID } from "@/lib/talerid/config";
import {
  addEmailSchema,
  changePasswordSchema,
  setPasswordSchema,
  updateBirthdaySchema,
  updateNameSchema,
  updatePhoneSchema,
} from "@/lib/validation";
import { writeAccessAudit } from "@/lib/audit/access-audit";

/** `field` — имя поля формы, если ошибка про одно поле; иначе ошибка общая. */
export class SettingsError extends Error {
  constructor(
    message: string,
    readonly field?: string,
  ) {
    super(message);
    this.name = "SettingsError";
  }
}

export const ALLOWED_CURRENCIES = ["USD", "EUR", "RUB", "GBP", "BRL"] as const;
export const ALLOWED_THEMES = ["light", "dark", "system"] as const;

export interface AccountSettings {
  id: string;
  username: string;
  name: string | null;
  /** Почта появляется только после открытия ссылки из письма. */
  email: string | null;
  phone: string | null;
  birthDay: number | null;
  birthMonth: number | null;
  preferredLocale: string;
  preferredCurrency: string;
  preferredTheme: string;
  receiptEmail: boolean;
  receiptPush: boolean;
  hasPassword: boolean;
  talerIdLinked: boolean;
  /** Ждёт ли подтверждения смена адреса: есть непросроченное письмо. */
  pendingEmail: string | null;
}

export async function readAccountSettings(userId: string): Promise<AccountSettings | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      username: true,
      name: true,
      email: true,
      phone: true,
      birthDay: true,
      birthMonth: true,
      preferredLocale: true,
      preferredCurrency: true,
      preferredTheme: true,
      receiptEmail: true,
      receiptPush: true,
      passwordHash: true,
      accounts: { where: { provider: TALERID_PROVIDER_ID }, select: { id: true } },
    },
  });
  if (!user) return null;

  const pending = await prisma.emailVerificationToken.findFirst({
    where: { userId, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: "desc" },
    select: { email: true },
  });

  const { passwordHash, accounts, ...rest } = user;
  return {
    ...rest,
    hasPassword: passwordHash != null,
    talerIdLinked: accounts.length > 0,
    pendingEmail: pending?.email ?? null,
  };
}

// ─── Профиль ──────────────────────────────────────────────────────────────

export interface ProfileInput {
  /** Пустая строка и `null` — это «очистить», как в форме кабинета. */
  name?: string | null;
  phone?: string | null;
  birthDay?: number | null;
  birthMonth?: number | null;
}

/**
 * Имя, телефон и день рождения §42 одним правилом.
 *
 * День и месяц — пара: либо оба, либо ни одного, иначе подарок ко дню
 * рождения приходился бы на неизвестную дату. Поэтому они проверяются вместе,
 * даже когда пришёл только один из них.
 */
export async function updateProfile(userId: string, input: ProfileInput): Promise<void> {
  const data: Record<string, string | number | null> = {};

  if ("name" in input) {
    const parsed = updateNameSchema.safeParse({ name: (input.name ?? "").trim() });
    if (!parsed.success) throw new SettingsError(parsed.error.issues[0].message, "name");
    data.name = parsed.data.name === "" ? null : parsed.data.name;
  }

  if ("phone" in input) {
    const parsed = updatePhoneSchema.safeParse({ phone: (input.phone ?? "").trim() });
    if (!parsed.success) throw new SettingsError(parsed.error.issues[0].message, "phone");
    data.phone = parsed.data.phone === "" ? null : parsed.data.phone;
  }

  if ("birthDay" in input || "birthMonth" in input) {
    const current = await prisma.user.findUnique({
      where: { id: userId },
      select: { birthDay: true, birthMonth: true },
    });
    const parsed = updateBirthdaySchema.safeParse({
      birthDay: "birthDay" in input ? (input.birthDay ?? null) : (current?.birthDay ?? null),
      birthMonth:
        "birthMonth" in input ? (input.birthMonth ?? null) : (current?.birthMonth ?? null),
    });
    if (!parsed.success) throw new SettingsError(parsed.error.issues[0].message, "birthday");
    data.birthDay = parsed.data.birthDay;
    data.birthMonth = parsed.data.birthMonth;
  }

  if (Object.keys(data).length === 0) throw new SettingsError("Нечего сохранять");
  await prisma.user.update({ where: { id: userId }, data });
}

// ─── Пароль ───────────────────────────────────────────────────────────────

/**
 * Смена пароля с проверкой текущего. Гасит все живые токены §15 и снимает
 * замок на попытки §47: аккаунт только что вернули себе.
 */
export async function changePassword(
  userId: string,
  input: { currentPassword: string; newPassword: string },
): Promise<{ revokedTokens: number }> {
  const parsed = changePasswordSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = typeof issue.path[0] === "string" ? issue.path[0] : undefined;
    throw new SettingsError(issue.message, field);
  }

  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { passwordHash: true },
  });
  if (!user) throw new SettingsError("Пользователь не найден");
  if (!user.passwordHash) throw new SettingsError("Пароль ещё не задан");
  if (!(await verifyPassword(parsed.data.currentPassword, user.passwordHash))) {
    throw new SettingsError("Неверный текущий пароль", "currentPassword");
  }

  const passwordHash = await hashPassword(parsed.data.newPassword);
  const revokedAt = new Date();
  return prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: userId },
      data: { passwordHash, failedLogins: 0, lockedUntil: null },
    });
    const revoked = await tx.userApiToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt },
    });
    // Личные токены §15 гасятся отзывом, а сеанс браузера — JWT в куке, и
    // отзывать его нечем: гасит его поднятая версия. Пункт 6 дополнения от
    // 2026-12-16.
    await bumpTokenVersion(userId, "password.changed", tx);
    // ред. 7 §3 — смена пароля пишется без значений: ни хеша, ни пароля.
    await writeAccessAudit(tx, {
      by: { actor: userId },
      action: "user.password.changed",
      entity: "User",
      entityId: userId,
      details: { path: "settings.change", revokedTokens: revoked.count },
    });
    return { revokedTokens: revoked.count };
  });
}

/**
 * Первый пароль аккаунта, созданного через Taler ID. Текущего пароля нет, и
 * спрашивать его нечего; запись условна на том, что хеша всё ещё нет, поэтому
 * этим путём нельзя переписать существующий пароль.
 */
export async function setFirstPassword(userId: string, newPassword: string): Promise<void> {
  const parsed = setPasswordSchema.safeParse({ newPassword });
  if (!parsed.success) throw new SettingsError(parsed.error.issues[0].message, "newPassword");

  const passwordHash = await hashPassword(parsed.data.newPassword);
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.user.updateMany({
      where: { id: userId, passwordHash: null },
      data: { passwordHash },
    });
    if (count === 0) throw new SettingsError("Пароль уже задан");
    await bumpTokenVersion(userId, "password.changed", tx);
    await writeAccessAudit(tx, {
      by: { actor: userId },
      action: "user.password.changed",
      entity: "User",
      entityId: userId,
      details: { path: "settings.first" },
    });
  });
}

// ─── Почта ────────────────────────────────────────────────────────────────

/**
 * Новый или первый адрес почты. `user.email` не меняется здесь: он меняется,
 * когда человек откроет ссылку из письма, — иначе адрес можно было бы
 * присвоить, не владея им.
 */
export async function requestEmailChange(
  userId: string,
  input: { email: string; locale?: string },
): Promise<{ email: string }> {
  const parsed = addEmailSchema.safeParse({ email: input.email.trim().toLowerCase() });
  if (!parsed.success) throw new SettingsError(parsed.error.issues[0].message, "email");

  const taken = await prisma.user.findUnique({
    where: { email: parsed.data.email },
    select: { id: true },
  });
  if (taken && taken.id !== userId) {
    throw new SettingsError("Этот email уже используется", "email");
  }

  if (await verificationLimitReached(parsed.data.email)) {
    throw new SettingsError("На этот email уже отправлено несколько писем. Попробуйте через час.");
  }

  const locale = toLocale(input.locale ?? "");
  // "en" — значение колонки по умолчанию, то есть «язык ещё не выбирали».
  await prisma.user.updateMany({
    where: { id: userId, preferredLocale: "en" },
    data: { preferredLocale: locale },
  });

  if (!(await issueEmailVerification(userId, parsed.data.email, locale))) {
    throw new SettingsError("Не удалось отправить письмо. Попробуйте позже.");
  }
  return { email: parsed.data.email };
}

// ─── Предпочтения ─────────────────────────────────────────────────────────

export interface PreferencesInput {
  locale?: string;
  currency?: string;
  theme?: string;
}

/** Язык §25, валюта и тема. Неизвестное значение молча не записывается. */
export async function updatePreferences(
  userId: string,
  input: PreferencesInput,
  knownLocales: readonly string[],
): Promise<void> {
  const data: Record<string, string> = {};
  if (input.locale && knownLocales.includes(input.locale)) data.preferredLocale = input.locale;
  if (input.currency && (ALLOWED_CURRENCIES as readonly string[]).includes(input.currency)) {
    data.preferredCurrency = input.currency;
  }
  if (input.theme && (ALLOWED_THEMES as readonly string[]).includes(input.theme)) {
    data.preferredTheme = input.theme;
  }
  if (Object.keys(data).length === 0) throw new SettingsError("Нечего сохранять");
  await prisma.user.update({ where: { id: userId }, data });
}

/** §46 — «клиент выбирает способ в настройках; по умолчанию только электронный». */
export async function updateReceiptDelivery(
  userId: string,
  input: { email: boolean; push: boolean },
): Promise<void> {
  await prisma.user.update({
    where: { id: userId },
    data: { receiptEmail: input.email, receiptPush: input.push },
  });
}

// ─── Taler ID ─────────────────────────────────────────────────────────────

/**
 * Отвязать Taler ID. Без пароля привязка — единственная дорога внутрь,
 * поэтому условие стоит в самом `deleteMany`: проверка и удаление не могут
 * разойтись между двумя запросами.
 */
export async function unlinkTalerId(userId: string): Promise<void> {
  const { count } = await prisma.account.deleteMany({
    where: {
      userId,
      provider: TALERID_PROVIDER_ID,
      user: { passwordHash: { not: null } },
    },
  });
  if (count === 0) throw new SettingsError("password_required");
}

// ─── Удаление аккаунта ────────────────────────────────────────────────────

/** §10 — удаление своего аккаунта. Подтверждение — свой же ник. */
export async function deleteOwnAccount(userId: string, confirm: string): Promise<void> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { username: true },
  });
  if (!user) throw new SettingsError("Пользователь не найден");
  if (confirm.trim().toLowerCase() !== user.username.toLowerCase()) {
    throw new SettingsError("Ник не совпадает", "confirm");
  }
  // onDelete: Cascade на связях User убирает избранное, сессии, привязки и
  // токены: больше здесь чистить нечего.
  await prisma.user.delete({ where: { id: userId } });
}
