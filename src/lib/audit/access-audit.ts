// Права и вход в общем `AuditLog` — ред. 7 §3.
//
// Смена роли, блокировка, смена пароля, второй фактор, почта, выдача и отзыв
// токенов и ключей: у каждой строки есть действующее лицо, «до», «после» и
// адрес. «До» и «после» — только поля белого списка `AUDIT_FIELDS`, поэтому
// пароль, его хеш, секрет второго фактора и сами токены сюда не попадают даже
// тогда, когда вызывающий по ошибке передал строку целиком.
//
// Адрес: если его не передали, берётся из текущего запроса; вне запроса
// (скрипт, воркер, тест) — null.

import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { auditSnapshot } from "./fields";
import { currentRequestMeta } from "./request-meta";

type Db = Prisma.TransactionClient | typeof prisma;

/** Кто сделал: id учётки, «script:<имя>@<пользователь ОС>» или «system». */
export type AccessActor = { actor: string; ip?: string | null };

export const ACCESS_ACTIONS = [
  "user.role.changed",
  "user.blocked",
  "user.unblocked",
  "user.password.changed",
  "user.email.changed",
  "two_factor.enabled",
  "two_factor.disabled",
  "api_token.minted",
  "api_token.revoked",
  "network.key.issued",
  "network.key.revoked",
  "point.key.issued",
  "point.key.revoked",
  "asset.key.issued",
  "asset.key.revoked",
  "bot.restart.requested",
  "bot.restarted",
] as const;

export type AccessAction = (typeof ACCESS_ACTIONS)[number];

export type AccessEntry = {
  by: AccessActor;
  action: AccessAction;
  entity: string;
  entityId: string;
  before?: unknown;
  after?: unknown;
  /** Не поля сущности: путь смены пароля, причина. Без секретов. */
  details?: Record<string, string | number | boolean | null>;
};

export async function accessAuditRow(entry: AccessEntry): Promise<Prisma.AuditLogUncheckedCreateInput> {
  const ip = entry.by.ip !== undefined ? entry.by.ip : (await currentRequestMeta()).ip;
  const before = auditSnapshot(entry.entity, entry.before);
  const afterFields = auditSnapshot(entry.entity, entry.after);
  const after = entry.details ? { ...(afterFields ?? {}), ...entry.details } : afterFields;
  return {
    actor: entry.by.actor,
    entity: entry.entity,
    entityId: entry.entityId,
    action: entry.action,
    before: (before ?? undefined) as Prisma.InputJsonValue | undefined,
    after: (after ?? undefined) as Prisma.InputJsonValue | undefined,
    ip,
  };
}

export async function writeAccessAudit(db: Db, entry: AccessEntry): Promise<void> {
  await db.auditLog.create({ data: await accessAuditRow(entry) });
}
