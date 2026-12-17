// Страница «Журнал» админки — ред. 7 §4: входы и действия, фильтры по учётке,
// адресу, исходу и дате.
//
// Только чтение. Ни правки, ни удаления журнала здесь нет и быть не должно —
// сторож `append-only.test.ts`.
//
// Права — здесь же, а не только в layout (ревью 7b, dex-53 16.12, А2): каждая
// функция чтения получает id того, кто смотрит, и сама сверяет его роль с базой.
// Layout в App Router не перерисовывается при переходах и границей не служит,
// а в журнале адреса, user-agent и длины введённого в поле ника.

import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ACCESS_ACTIONS } from "./access-audit";
import { LOGIN_OUTCOMES, type LoginOutcome } from "./login-events";

export const JOURNAL_PAGE_SIZE = 100;
/** Дальше пятидесятой страницы не листаем — сузьте фильтр (Б13). */
export const JOURNAL_MAX_PAGE = 50;

/** Смотреть журнал может только ADMIN — по базе, а не по куке. */
export class JournalForbidden extends Error {
  constructor() {
    super("журнал — только для ADMIN");
    this.name = "JournalForbidden";
  }
}

async function assertJournalViewer(viewerId: string): Promise<void> {
  if (!viewerId) throw new JournalForbidden();
  const viewer = await prisma.user.findUnique({ where: { id: viewerId }, select: { role: true } });
  if (viewer?.role !== "ADMIN") throw new JournalForbidden();
}

/** Курсор: время и ключ последней показанной строки. */
export type JournalCursor = { at: Date; key: string };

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
  /** Номер страницы — для счёта и потолка; положение задаёт курсор. */
  page: number;
  after?: JournalCursor;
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
    page: pageOf(one(raw.page)),
    after: cursorOf(one(raw.after)),
  };
}

function pageOf(value: string | undefined): number {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 ? Math.min(n, JOURNAL_MAX_PAGE) : 1;
}

/** «2026-12-16T10:00:00.000Z~l:ckxyz» → курсор; всё непонятное — без курсора. */
function cursorOf(value: string | undefined): JournalCursor | undefined {
  const m = value?.match(/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z)~((?:[al]:)?[a-z0-9]{1,40})$/);
  if (!m) return undefined;
  const at = new Date(m[1]);
  return Number.isNaN(at.getTime()) ? undefined : { at, key: m[2] };
}

/** Курсор строки для ссылки «дальше». */
export function cursorParam(row: { at: Date; id: string }): string {
  return `${row.at.toISOString()}~${row.id}`;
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
  method: string;
  outcome: string;
  ip: string | null;
  userAgent: string | null;
};

export async function readLoginJournal(
  viewerId: string,
  filters: JournalFilters,
): Promise<{ rows: LoginRow[]; total: number; more: boolean }> {
  await assertJournalViewer(viewerId);
  const userId = await accountId(filters);
  // Учётки с таким ником нет — и строк по нему нет: введённые ники не хранятся.
  if (userId === null) return { rows: [], total: 0, more: false };
  const at = range(filters);
  const where: Prisma.LoginEventWhereInput = {
    ...(userId !== undefined ? { userId } : {}),
    ...(filters.ip ? { ip: { startsWith: filters.ip } } : {}),
    ...(filters.outcome ? { outcome: filters.outcome } : {}),
    ...(at ? { at } : {}),
  };
  const after = filters.after;
  const page: Prisma.LoginEventWhereInput = after
    ? { AND: [where, { OR: [{ at: { lt: after.at } }, { at: after.at, id: { lt: after.key } }] }] }
    : where;
  const [rows, total] = await Promise.all([
    prisma.loginEvent.findMany({
      where: page,
      orderBy: [{ at: "desc" }, { id: "desc" }],
      take: JOURNAL_PAGE_SIZE + 1,
    }),
    prisma.loginEvent.count({ where }),
  ]);
  return {
    rows: rows.slice(0, JOURNAL_PAGE_SIZE).map((r) => ({
      id: r.id,
      at: r.at,
      username: r.username,
      login: r.login,
      loginLength: r.loginLength,
      method: r.method,
      outcome: r.outcome,
      ip: r.ip,
      userAgent: r.userAgent,
    })),
    total,
    more: rows.length > JOURNAL_PAGE_SIZE && filters.page < JOURNAL_MAX_PAGE,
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
 * Где продолжать одну из двух таблиц после курсора. Ключ строки — «a:<id>»
 * (журнал администраторов) или «l:<id>» (AuditLog), порядок — время по убыванию,
 * при равном времени ключ по убыванию: сначала «l:», потом «a:».
 */
function afterCursor(prefix: "a:" | "l:", after: JournalCursor | undefined) {
  if (!after) return null;
  const sameTime =
    after.key.startsWith(prefix)
      ? { id: { lt: after.key.slice(2) } }
      : prefix === "a:" && after.key.startsWith("l:")
        ? {}
        : null;
  return { before: after.at, sameTime };
}

/**
 * Действия: журнал администраторов и строки прав из `AuditLog` (только виды
 * ред. 7 §3 — деньги и энергия сюда не смешиваются). Две таблицы сливаются по
 * времени; положение задаёт курсор, и каждая читает не больше страницы и одной
 * строки сверх — сколько бы страниц ни пролистали (Б13).
 */
export async function readActionJournal(
  viewerId: string,
  filters: JournalFilters,
): Promise<{ rows: ActionRow[]; more: boolean }> {
  await assertJournalViewer(viewerId);
  const userId = await accountId(filters);
  if (userId === null) return { rows: [], more: false };
  const at = range(filters);
  const window = JOURNAL_PAGE_SIZE + 1;
  const adminAfter = afterCursor("a:", filters.after);
  const accessAfter = afterCursor("l:", filters.after);

  const adminWhere: Prisma.AdminAuditLogWhereInput = {
    AND: [
      {
        ...(userId ? { OR: [{ actorId: userId }, { targetId: userId }] } : {}),
        ...(filters.ip ? { ip: { startsWith: filters.ip } } : {}),
        ...(at ? { createdAt: at } : {}),
      },
      ...(adminAfter
        ? [
            {
              OR: [
                { createdAt: { lt: adminAfter.before } },
                ...(adminAfter.sameTime ? [{ createdAt: adminAfter.before, ...adminAfter.sameTime }] : []),
              ],
            },
          ]
        : []),
    ],
  };
  const accessWhere: Prisma.AuditLogWhereInput = {
    AND: [
      {
        action: { in: [...ACCESS_ACTIONS] },
        ...(userId ? { OR: [{ actor: userId }, { entityId: userId }] } : {}),
        ...(filters.ip ? { ip: { startsWith: filters.ip } } : {}),
        ...(at ? { at } : {}),
      },
      ...(accessAfter
        ? [
            {
              OR: [
                { at: { lt: accessAfter.before } },
                ...(accessAfter.sameTime ? [{ at: accessAfter.before, ...accessAfter.sameTime }] : []),
              ],
            },
          ]
        : []),
    ],
  };

  const [admin, access] = await Promise.all([
    prisma.adminAuditLog.findMany({ where: adminWhere, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: window }),
    prisma.auditLog.findMany({ where: accessWhere, orderBy: [{ at: "desc" }, { id: "desc" }], take: window }),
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
  ].sort((a, b) => b.at.getTime() - a.at.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));

  return {
    rows: merged.slice(0, JOURNAL_PAGE_SIZE),
    more: merged.length > JOURNAL_PAGE_SIZE && filters.page < JOURNAL_MAX_PAGE,
  };
}

/** Ники для id действующих лиц и целей — чтобы на странице стояли люди, а не cuid. */
export async function usernamesFor(viewerId: string, ids: string[]): Promise<Map<string, string>> {
  await assertJournalViewer(viewerId);
  const unique = [...new Set(ids.filter((id) => /^c[a-z0-9]{20,}$/.test(id)))];
  if (unique.length === 0) return new Map();
  const users = await prisma.user.findMany({ where: { id: { in: unique } }, select: { id: true, username: true } });
  return new Map(users.map((u) => [u.id, u.username]));
}
