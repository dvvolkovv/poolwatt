// Страница «Журнал» админки — ред. 7 §4: входы и действия, фильтры по учётке,
// адресу, исходу и дате.
//
// Только чтение. Ни правки, ни удаления журнала здесь нет и быть не должно —
// сторож `append-only.test.ts`.

import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ACCESS_ACTIONS } from "./access-audit";
import { LOGIN_OUTCOMES, type LoginOutcome } from "./login-events";

export const JOURNAL_PAGE_SIZE = 100;

export type JournalKind = "logins" | "actions";

export type JournalFilters = {
  kind: JournalKind;
  /** Ник учётки — как его видит администратор. */
  account?: string;
  /** Адрес целиком или его начало («203.0.113.»). */
  ip?: string;
  outcome?: LoginOutcome;
  from?: Date;
  to?: Date;
  page: number;
};

type Raw = Record<string, string | string[] | undefined>;

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() || undefined;

function day(value: string | undefined, endOfDay: boolean): Date | undefined {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const d = new Date(`${value}T${endOfDay ? "23:59:59.999" : "00:00:00.000"}Z`);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

/** Фильтры из адреса страницы. Всё непонятное — как будто фильтра нет. */
export function parseJournalFilters(raw: Raw): JournalFilters {
  const kind = one(raw.kind) === "actions" ? "actions" : "logins";
  const account = one(raw.account)?.toLowerCase();
  const ip = one(raw.ip);
  const outcome = one(raw.outcome);
  return {
    kind,
    account: account && /^[a-z0-9_-]{1,30}$/.test(account) ? account : undefined,
    ip: ip && /^[0-9a-fA-F:.]{1,45}$/.test(ip) ? ip : undefined,
    outcome: LOGIN_OUTCOMES.includes(outcome as LoginOutcome) ? (outcome as LoginOutcome) : undefined,
    from: day(one(raw.from), false),
    to: day(one(raw.to), true),
    page: Math.max(1, Number(one(raw.page)) || 1),
  };
}

function range(filters: JournalFilters): Prisma.DateTimeFilter | undefined {
  if (!filters.from && !filters.to) return undefined;
  return { ...(filters.from ? { gte: filters.from } : {}), ...(filters.to ? { lte: filters.to } : {}) };
}

/** Учётка по нику; несуществующий ник — пустая выборка, а не «все». */
async function accountId(filters: JournalFilters): Promise<string | null | undefined> {
  if (!filters.account) return undefined;
  const user = await prisma.user.findUnique({ where: { username: filters.account }, select: { id: true } });
  return user?.id ?? null;
}

export type LoginRow = {
  id: string;
  at: Date;
  username: string | null;
  login: string | null;
  loginLength: number | null;
  loginPrefix: string | null;
  method: string;
  outcome: string;
  ip: string | null;
  userAgent: string | null;
};

export async function readLoginJournal(filters: JournalFilters): Promise<{ rows: LoginRow[]; total: number }> {
  const userId = await accountId(filters);
  const at = range(filters);
  const where: Prisma.LoginEventWhereInput = {
    ...(userId !== undefined
      ? userId === null
        ? { login: filters.account }
        : { userId }
      : {}),
    ...(filters.ip ? { ip: { startsWith: filters.ip } } : {}),
    ...(filters.outcome ? { outcome: filters.outcome } : {}),
    ...(at ? { at } : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.loginEvent.findMany({
      where,
      orderBy: { at: "desc" },
      skip: (filters.page - 1) * JOURNAL_PAGE_SIZE,
      take: JOURNAL_PAGE_SIZE,
      include: { user: { select: { username: true } } },
    }),
    prisma.loginEvent.count({ where }),
  ]);
  return {
    rows: rows.map((r) => ({
      id: r.id,
      at: r.at,
      username: r.user?.username ?? null,
      login: r.login,
      loginLength: r.loginLength,
      loginPrefix: r.loginPrefix,
      method: r.method,
      outcome: r.outcome,
      ip: r.ip,
      userAgent: r.userAgent,
    })),
    total,
  };
}

export type ActionRow = {
  id: string;
  at: Date;
  /** «admin» — журнал действий администраторов, «access» — права и вход в AuditLog. */
  source: "admin" | "access";
  actor: string;
  action: string;
  target: string;
  ip: string | null;
  before: unknown;
  after: unknown;
};

/**
 * Действия: журнал администраторов и строки прав из `AuditLog` (только виды
 * ред. 7 §3 — деньги и энергия сюда не смешиваются). Две таблицы сливаются по
 * времени, поэтому каждая читается до конца страницы, а не со смещения.
 */
export async function readActionJournal(filters: JournalFilters): Promise<{ rows: ActionRow[]; more: boolean }> {
  const userId = await accountId(filters);
  if (userId === null) return { rows: [], more: false };
  const at = range(filters);
  const window = filters.page * JOURNAL_PAGE_SIZE + 1;

  const adminWhere: Prisma.AdminAuditLogWhereInput = {
    ...(userId ? { OR: [{ actorId: userId }, { targetId: userId }] } : {}),
    ...(filters.ip ? { ip: { startsWith: filters.ip } } : {}),
    ...(at ? { createdAt: at } : {}),
  };
  const accessWhere: Prisma.AuditLogWhereInput = {
    action: { in: [...ACCESS_ACTIONS] },
    ...(userId ? { OR: [{ actor: userId }, { entityId: userId }] } : {}),
    ...(filters.ip ? { ip: { startsWith: filters.ip } } : {}),
    ...(at ? { at } : {}),
  };

  const [admin, access] = await Promise.all([
    prisma.adminAuditLog.findMany({ where: adminWhere, orderBy: { createdAt: "desc" }, take: window }),
    prisma.auditLog.findMany({ where: accessWhere, orderBy: { at: "desc" }, take: window }),
  ]);

  const merged: ActionRow[] = [
    ...admin.map((r) => ({
      id: `a:${r.id}`,
      at: r.createdAt,
      source: "admin" as const,
      actor: r.actorLabel || r.actorId || "",
      action: r.action,
      target: `${r.targetType}/${r.targetId}`,
      ip: r.ip,
      before: r.before,
      after: r.after ?? r.details,
    })),
    ...access.map((r) => ({
      id: `l:${r.id}`,
      at: r.at,
      source: "access" as const,
      actor: r.actor,
      action: r.action,
      target: `${r.entity}/${r.entityId}`,
      ip: r.ip,
      before: r.before,
      after: r.after,
    })),
  ].sort((a, b) => b.at.getTime() - a.at.getTime());

  const start = (filters.page - 1) * JOURNAL_PAGE_SIZE;
  return { rows: merged.slice(start, start + JOURNAL_PAGE_SIZE), more: merged.length > start + JOURNAL_PAGE_SIZE };
}

/** Ники для id действующих лиц и целей — чтобы на странице стояли люди, а не cuid. */
export async function usernamesFor(ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter((id) => /^c[a-z0-9]{20,}$/.test(id)))];
  if (unique.length === 0) return new Map();
  const users = await prisma.user.findMany({ where: { id: { in: unique } }, select: { id: true, username: true } });
  return new Map(users.map((u) => [u.id, u.username]));
}
