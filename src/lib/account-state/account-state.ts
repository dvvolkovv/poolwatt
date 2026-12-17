// Свежее состояние учётки — то, по чему решается каждый запрос.
//
// Пункт 6 дополнения к поручению PLWT от 2026-12-16. Сеанс браузера это JWT на
// 30 суток: он подписан, и до появления этой сверки сайт на запросе не смотрел
// на учётку вовсе. Значит, заблокированный входил, сменивший пароль оставался
// впущенным со старого устройства, а понижённый в правах ещё месяц ходил
// администратором. Удаление строк `Session` тут не помогало и не могло: при
// стратегии `jwt` этих строк не бывает вовсе.
//
// Цена решения названа честно: один запрос в базу на каждый запрос к сайту.
// Владелец выбрал её сознательно — «чинить», решение от 2026-12-16.

import type { Prisma, Role } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { writeAccessAudit, type AccessActor } from "@/lib/audit/access-audit";

export type AccountState = {
  id: string;
  username: string;
  name: string | null;
  email: string | null;
  role: Role;
  tokenVersion: number;
  blockedAt: Date | null;
  blockedReason: string | null;
};

/** Почему запрос отклонён. `null` — не отклонён. */
export type AccountRefusal = "no-account" | "blocked" | "stale-token";

/** Поводы погасить выданные токены — они же причины в журнале. */
export type RevocationReason =
  | "password.changed"
  | "role.changed"
  | "account.blocked"
  | "account.unblocked"
  | "ops.fixture-lockdown";

const SELECT = {
  id: true,
  username: true,
  name: true,
  email: true,
  role: true,
  tokenVersion: true,
  blockedAt: true,
  blockedReason: true,
} satisfies Prisma.UserSelect;

/** Состояние учётки прямо сейчас, без оглядки на то, что записано в токене. */
export async function readAccountState(userId: string): Promise<AccountState | null> {
  if (!userId) return null;
  return prisma.user.findUnique({ where: { id: userId }, select: SELECT });
}

/**
 * Версия, которую несёт токен.
 *
 * Токен, выписанный до появления поля, версии не несёт — и это версия 0, а не повод
 * пропустить проверку: иначе достаточно было бы предъявить старый токен, чтобы
 * сверки не было. Значение не того вида — это вообще не версия, и совпасть оно
 * не должно ни с чем, поэтому −1.
 */
export function tokenVersionOf(token: { tokenVersion?: unknown }): number {
  const raw = token.tokenVersion;
  if (raw === undefined || raw === null) return 0;
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0) return -1;
  return raw;
}

/** Решение по одному запросу: пускать или нет. */
export function accountRefusal(
  state: AccountState | null,
  tokenVersion: number,
): AccountRefusal | null {
  if (!state) return "no-account";
  if (state.blockedAt) return "blocked";
  if (state.tokenVersion !== tokenVersion) return "stale-token";
  return null;
}

/**
 * Решение на выписке нового токена — пункт 0 дополнения (ред. 5).
 *
 * На входе сверять версию не с чем: токен только что родился и версии ещё не
 * несёт, а `tokenVersionOf` честно считает такой токен нулевым. Поэтому выписка
 * спрашивает только то, что на входе и имеет смысл — учётка есть и не закрыта, —
 * а версию берёт из базы. Без этого смена пароля, смена роли и разблокировка
 * закрывали вход навсегда: версия учётки ≥ 1 против нуля в новом токене.
 */
export function issuanceRefusal(state: AccountState | null): AccountRefusal | null {
  if (!state) return "no-account";
  if (state.blockedAt) return "blocked";
  return null;
}

/**
 * +1 к версии — все выданные учётке токены входа гаснут на следующем же
 * запросе. Строка в журнале обязательна: иначе разлогин целой учётки нигде не
 * виден.
 */
export async function bumpTokenVersion(
  userId: string,
  reason: RevocationReason,
  client: Prisma.TransactionClient = prisma,
): Promise<number> {
  const updated = await client.user.update({
    where: { id: userId },
    data: { tokenVersion: { increment: 1 } },
    select: { tokenVersion: true },
  });
  await client.auditLog.create({
    data: {
      actor: userId,
      entity: "User",
      entityId: userId,
      action: "user.tokens.revoked",
      after: { reason, tokenVersion: updated.tokenVersion },
    },
  });
  return updated.tokenVersion;
}

/** Поля учётки, которые журнал прав видит «до» и «после». */
const USER_AUDIT_SELECT = {
  id: true,
  username: true,
  role: true,
  email: true,
  blockedAt: true,
  blockedReason: true,
} satisfies Prisma.UserSelect;

/**
 * Что дописать в ту же транзакцию, что и само изменение, — строку журнала
 * администраторов у скрипта (ревью 7b, Б3): упала запись — нет и изменения.
 * «До» и «после» — из базы, а не собранные вызывающим (Б15).
 */
export type AlsoInTransaction = (
  tx: Prisma.TransactionClient,
  change: { before: unknown; after: unknown },
) => Promise<void>;

/**
 * Закрыть учётку. Ни браузер, ни личный токен `/v1` после этого не проходят.
 * ред. 7 §3 — строка `user.blocked` с тем, кто закрыл, «до», «после» и адресом.
 */
export async function blockUser(
  userId: string,
  reason: string,
  by: AccessActor,
  also?: AlsoInTransaction,
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const before = await tx.user.findUnique({ where: { id: userId }, select: USER_AUDIT_SELECT });
    const after = await tx.user.update({
      where: { id: userId },
      data: { blockedAt: new Date(), blockedReason: reason },
      select: USER_AUDIT_SELECT,
    });
    await bumpTokenVersion(userId, "account.blocked", tx);
    await writeAccessAudit(tx, {
      by,
      action: "user.blocked",
      entity: "User",
      entityId: userId,
      before,
      after,
    });
    if (also) await also(tx, { before, after });
  });
}

/** Открыть учётку обратно. Версия поднимается и здесь: прежние токены мертвы. */
export async function unblockUser(userId: string, by: AccessActor, also?: AlsoInTransaction): Promise<void> {
  await prisma.$transaction(async (tx) => {
    const before = await tx.user.findUnique({ where: { id: userId }, select: USER_AUDIT_SELECT });
    const after = await tx.user.update({
      where: { id: userId },
      data: { blockedAt: null, blockedReason: null },
      select: USER_AUDIT_SELECT,
    });
    await bumpTokenVersion(userId, "account.unblocked", tx);
    await writeAccessAudit(tx, {
      by,
      action: "user.unblocked",
      entity: "User",
      entityId: userId,
      before,
      after,
    });
    if (also) await also(tx, { before, after });
  });
}

/**
 * Сменить роль. Версия поднимается, потому что права в токене — снимок: без
 * этого понижённый в правах ходил бы администратором до конца срока токена.
 * ред. 7 §3 — строка `user.role.changed`: кто, «до», «после», адрес. Роль, которая
 * уже такая, не меняется и строки не пишет.
 */
export async function setUserRole(
  userId: string,
  role: Role,
  by: AccessActor,
  also?: AlsoInTransaction,
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    const before = await tx.user.findUnique({ where: { id: userId }, select: USER_AUDIT_SELECT });
    if (!before || before.role === role) return false;
    const after = await tx.user.update({ where: { id: userId }, data: { role }, select: USER_AUDIT_SELECT });
    await bumpTokenVersion(userId, "role.changed", tx);
    await writeAccessAudit(tx, {
      by,
      action: "user.role.changed",
      entity: "User",
      entityId: userId,
      before,
      after,
    });
    if (also) await also(tx, { before, after });
    return true;
  });
}
