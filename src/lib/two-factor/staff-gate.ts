// §47 «вход с двухфакторной аутентификацией» — кого это касается.
//
// Субъект §47 — сотрудник: человек с ролью в сети, любой, включая свою роль,
// собранную из набора прав. Его паролем открываются наряды, склад и
// документы сети, поэтому одного пароля мало.
//
// Водителя это не касается: §47 про сотрудников, и требовать второй фактор от
// человека с кошельком — наша выдумка, а не ТЗ. Оператору платформы фактор
// предлагается, но не навязывается: сорванное включение заперло бы снаружи
// единственный аккаунт, который модерирует листинг.
//
// Сотрудник без фактора всё же входит — иначе приглашённый инженер не смог бы
// включить фактор ни разу, — но рабочие страницы его не пускают, а отправляют
// включать. Это и есть «вход с двухфакторной аутентификацией» на практике:
// работать без второго фактора нельзя.

import { prisma } from "@/lib/prisma";

export type StaffTwoFactorState = "not_staff" | "enrol_required" | "ready";

/** Требует ли §47 второй фактор от этого человека. */
export async function requiresTwoFactor(userId: string): Promise<boolean> {
  const staff = await prisma.employee.count({ where: { userId } });
  return staff > 0;
}

export async function staffTwoFactorState(
  userId: string,
): Promise<StaffTwoFactorState> {
  const [staff, factor] = await Promise.all([
    prisma.employee.count({ where: { userId } }),
    prisma.userTwoFactor.findUnique({
      where: { userId },
      select: { confirmedAt: true },
    }),
  ]);
  if (staff === 0) return "not_staff";
  return factor?.confirmedAt ? "ready" : "enrol_required";
}

/** Куда отправить сотрудника, которому нечем подтвердить вход. */
export function enrolmentPath(locale: string): string {
  return `/${locale}/me/settings/two-factor?reason=staff`;
}

/**
 * Серверная защита рабочих страниц: сотрудника без второго фактора отправляет
 * его включать. Владельца сети и водителя не касается (см. начало файла).
 */
export async function requireStaffTwoFactor(
  userId: string,
  locale: string,
): Promise<void> {
  const { redirect } = await import("next/navigation");
  if ((await staffTwoFactorState(userId)) === "enrol_required") {
    redirect(enrolmentPath(locale));
  }
}

/**
 * Для методов API: сотруднику без второго фактора рабочие методы недоступны —
 * иначе §47 обходился бы запросом к `/v1`, минуя страницу, которая просит
 * включить фактор.
 */
export async function staffNeedsEnrolment(userId: string): Promise<boolean> {
  return (await staffTwoFactorState(userId)) === "enrol_required";
}
