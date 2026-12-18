// Журнал действий администраторов — ред. 7 §2.
//
// Почему `AdminAuditLog` был пуст за всё время: модель пришла из trientes
// вместе с заготовкой кабинета (коммит 860f3446), а код, который в неё писал,
// сюда не перенесли — ни одна строка сайта, скрипта или воркера не звала
// `adminAuditLog.create`. Действия админки писали, в лучшем случае, в общий
// `AuditLog` как обычные изменения, без адреса и без «до».
//
// Теперь каждое действие с правом ADMIN — серверное действие админки,
// изменяющий маршрут `/v1/admin`, админский скрипт — пишет сюда строку: кто,
// что, над чем, когда, с какого адреса, «до» и «после». «До» и «после» идут
// через белый список `auditSnapshot`. Сторож — `admin-guard.test.ts`.
//
// Журнал только дописывается: здесь нет ни правки, ни удаления, и сторож
// `append-only.test.ts` не даст их завести ни в одном маршруте или действии.

import { userInfo } from "node:os";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { auditSnapshot } from "./fields";
import { requestClientAddress } from "./client-address";
import { currentRequestMeta } from "./request-meta";

type Db = Prisma.TransactionClient | typeof prisma;

/** Администратор с сеансом или скрипт без него. */
export type AdminActor =
  | { userId: string; ip: string | null }
  | { script: string };

/** «script:<имя>@<пользователь ОС>» — подпись скрипта, у которого нет учётки. */
export function scriptActor(name: string, osUser: string = safeOsUser()): AdminActor {
  return { script: `${name}@${osUser}` };
}

function safeOsUser(): string {
  try {
    return userInfo().username || "unknown";
  } catch {
    return process.env.USER || "unknown";
  }
}

export function actorLabel(actor: AdminActor): string {
  return "script" in actor ? `script:${actor.script}` : actor.userId;
}

/** Администратор серверного действия: адрес берётся из текущего запроса. */
export async function adminFromAction(userId: string): Promise<AdminActor> {
  return { userId, ip: (await currentRequestMeta()).ip };
}

/** Администратор маршрута `/v1/admin`: адрес — из заголовков этого запроса. */
export function adminFromRequest(userId: string, req: { headers: Headers }): AdminActor {
  return { userId, ip: requestClientAddress(req.headers) };
}

export type AdminActionEntry = {
  actor: AdminActor;
  /** «fee-plan.saved», «listing.decided», «user.role.changed», … */
  action: string;
  /** Имя сущности — ключ белого списка `AUDIT_FIELDS`. */
  targetType: string;
  targetId: string;
  /** Строка до изменения — в журнал попадут только поля из белого списка. */
  before?: unknown;
  after?: unknown;
  /** Параметры действия, которые не поля сущности (решение, причина). Без секретов. */
  details?: Record<string, string | number | boolean | null>;
};

export function adminActionRow(entry: AdminActionEntry): Prisma.AdminAuditLogUncheckedCreateInput {
  const before = auditSnapshot(entry.targetType, entry.before);
  const after = auditSnapshot(entry.targetType, entry.after);
  return {
    actorId: "script" in entry.actor ? null : entry.actor.userId,
    actorLabel: actorLabel(entry.actor),
    action: entry.action,
    targetType: entry.targetType,
    targetId: entry.targetId,
    details: (entry.details ?? undefined) as Prisma.InputJsonValue | undefined,
    before: (before ?? undefined) as Prisma.InputJsonValue | undefined,
    after: (after ?? undefined) as Prisma.InputJsonValue | undefined,
    ip: "script" in entry.actor ? null : entry.actor.ip,
  };
}

/**
 * Записать действие администратора. Ошибка записи не глотается: действие без
 * строки в журнале — это ровно то, чего ред. 7 не допускает. Для транзакции
 * действия — передайте её клиент `db`, и упавшая запись откатит действие.
 */
export async function recordAdminAction(entry: AdminActionEntry, db: Db = prisma): Promise<void> {
  await db.adminAuditLog.create({ data: adminActionRow(entry) });
}

/**
 * Писатель строки журнала **внутри** транзакции действия — закрытие долга
 * «атомарность» ред. 7 §2.
 *
 * Служба зовёт его своей транзакцией и своим результатом, а строку журнала
 * собирает граница запроса: только она знает, кто администратор и с какого
 * адреса пришёл (`client-address` читают лишь журналы и вход — сторож
 * `client-address-imports.test.ts`). Упала запись — откатилось и действие:
 * действие без строки в журнале ред. 7 не допускает.
 */
export type { TxLog as AdminLogIn } from "./tx-log";

/**
 * Записать действие, которое уже сделал сервис без транзакции наружу (ревью 7b,
 * Б3, компромисс dex-53 16:18): действие в базе, и откатить его нечем. Тогда
 * запись не бросает — иначе письмо о решении не уходило бы из-за журнала, —
 * а её сбой идёт в лог именем и кодом, без аргументов. Возвращает, легла ли
 * строка. Это открытый долг «атомарность»: сервисам нужен параметр tx.
 */
export async function recordAdminActionOrLog(entry: AdminActionEntry): Promise<boolean> {
  try {
    await recordAdminAction(entry);
    return true;
  } catch (error) {
    const e = error as { name?: unknown; code?: unknown } | null;
    console.error("[admin-audit] строка журнала администраторов не легла", {
      action: entry.action,
      targetType: entry.targetType,
      name: typeof e?.name === "string" ? e.name : typeof error,
      code: typeof e?.code === "string" || typeof e?.code === "number" ? String(e.code) : null,
    });
    return false;
  }
}
