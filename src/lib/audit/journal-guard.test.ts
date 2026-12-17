// Права страницы «Журнал» — ревью 7b (dex-53, 16.12), А2 и Б13.
//
// Layout в App Router не перерисовывается при переходах и границей не служит,
// поэтому проверка ADMIN стоит в самой странице до чтения данных и ещё раз в
// каждой функции чтения. Клиент базы подменён: ни одна проверка здесь в базу
// не ходит.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    user: { findUnique: vi.fn(), findMany: vi.fn() },
    loginEvent: { findMany: vi.fn(), count: vi.fn() },
    adminAuditLog: { findMany: vi.fn() },
    auditLog: { findMany: vi.fn() },
  },
}));

import { prisma } from "@/lib/prisma";
import {
  JOURNAL_MAX_PAGE,
  JOURNAL_PAGE_SIZE,
  JournalForbidden,
  cursorParam,
  parseJournalFilters,
  readActionJournal,
  readLoginJournal,
  usernamesFor,
} from "./journal";

const db = prisma as unknown as {
  user: { findUnique: ReturnType<typeof vi.fn>; findMany: ReturnType<typeof vi.fn> };
  loginEvent: { findMany: ReturnType<typeof vi.fn>; count: ReturnType<typeof vi.fn> };
  adminAuditLog: { findMany: ReturnType<typeof vi.fn> };
  auditLog: { findMany: ReturnType<typeof vi.fn> };
};

beforeEach(() => {
  for (const group of Object.values(db)) for (const fn of Object.values(group)) fn.mockReset();
  db.loginEvent.findMany.mockResolvedValue([]);
  db.loginEvent.count.mockResolvedValue(0);
  db.adminAuditLog.findMany.mockResolvedValue([]);
  db.auditLog.findMany.mockResolvedValue([]);
  db.user.findMany.mockResolvedValue([]);
});

const filters = parseJournalFilters({});

describe("функции чтения сами сверяют роль по базе", () => {
  for (const [name, read] of [
    ["readLoginJournal", (viewer: string) => readLoginJournal(viewer, filters)],
    ["readActionJournal", (viewer: string) => readActionJournal(viewer, { ...filters, kind: "actions" })],
    ["usernamesFor", (viewer: string) => usernamesFor(viewer, ["ckaaaaaaaaaaaaaaaaaaaaaaa"])],
  ] as const) {
    it(`${name}: не ADMIN — отказ, и журнал не читается`, async () => {
      db.user.findUnique.mockResolvedValue({ role: "USER" });
      await expect(read("u-user")).rejects.toBeInstanceOf(JournalForbidden);
      expect(db.loginEvent.findMany).not.toHaveBeenCalled();
      expect(db.adminAuditLog.findMany).not.toHaveBeenCalled();
      expect(db.auditLog.findMany).not.toHaveBeenCalled();
      expect(db.user.findMany).not.toHaveBeenCalled();
    });

    it(`${name}: учётки нет или id пуст — отказ`, async () => {
      db.user.findUnique.mockResolvedValue(null);
      await expect(read("u-gone")).rejects.toBeInstanceOf(JournalForbidden);
      await expect(read("")).rejects.toBeInstanceOf(JournalForbidden);
    });

    it(`${name}: ADMIN — читает`, async () => {
      db.user.findUnique.mockResolvedValue({ role: "ADMIN" });
      await expect(read("u-admin")).resolves.toBeDefined();
    });
  }
});

describe("страница проверяет права до первого чтения", () => {
  const page = readFileSync(join(process.cwd(), "src/app/[locale]/admin/journal/page.tsx"), "utf8");
  const code = page
    .split("\n")
    .filter((l) => !l.trim().startsWith("//") && !l.trim().startsWith("*"))
    .join("\n");

  it("auth() и isPlatformOperator стоят до parseJournalFilters и до любого read…", () => {
    const check = code.indexOf("isPlatformOperator(");
    expect(code.indexOf("await auth()")).toBeGreaterThan(-1);
    expect(check).toBeGreaterThan(code.indexOf("await auth()"));
    for (const call of ["parseJournalFilters(", "readLoginJournal(", "readActionJournal(", "usernamesFor("]) {
      expect(code.indexOf(call), call).toBeGreaterThan(check);
    }
  });

  it("каждое чтение получает id того, кто смотрит", () => {
    expect(code).toMatch(/readLoginJournal\(viewerId,/);
    expect(code).toMatch(/readActionJournal\(viewerId,/);
    expect(code).toMatch(/usernamesFor\(viewerId,/);
  });
});

describe("листание (Б13)", () => {
  it("страница — целое от 1 до потолка", () => {
    expect(parseJournalFilters({ page: "0" }).page).toBe(1);
    expect(parseJournalFilters({ page: "-3" }).page).toBe(1);
    expect(parseJournalFilters({ page: "2.5" }).page).toBe(1);
    expect(parseJournalFilters({ page: "abc" }).page).toBe(1);
    expect(parseJournalFilters({ page: "7" }).page).toBe(7);
    expect(parseJournalFilters({ page: "100000" }).page).toBe(JOURNAL_MAX_PAGE);
  });

  it("курсор разбирается и собирается обратно; мусор — без курсора", () => {
    const at = new Date("2026-12-16T10:00:00.000Z");
    const after = cursorParam({ at, id: "l:ckabc123" });
    expect(parseJournalFilters({ after }).after).toEqual({ at, key: "l:ckabc123" });
    expect(parseJournalFilters({ after: "вчера~x" }).after).toBeUndefined();
    expect(parseJournalFilters({ after: "2026-12-16T10:00:00.000Z~'; drop" }).after).toBeUndefined();
  });

  it("сколько бы ни листали, каждая таблица читает не больше страницы и одной строки", async () => {
    db.user.findUnique.mockResolvedValue({ role: "ADMIN" });
    const deep = parseJournalFilters({
      kind: "actions",
      page: String(JOURNAL_MAX_PAGE),
      after: "2026-12-16T10:00:00.000Z~a:ckabc123",
    });
    await readActionJournal("u-admin", deep);
    expect(db.adminAuditLog.findMany.mock.calls[0][0].take).toBe(JOURNAL_PAGE_SIZE + 1);
    expect(db.auditLog.findMany.mock.calls[0][0].take).toBe(JOURNAL_PAGE_SIZE + 1);
    await readLoginJournal("u-admin", { ...deep, kind: "logins" });
    expect(db.loginEvent.findMany.mock.calls[0][0].take).toBe(JOURNAL_PAGE_SIZE + 1);
    expect(db.loginEvent.findMany.mock.calls[0][0]).not.toHaveProperty("skip");
  });

  it("на потолке «дальше» нет, даже если строки есть", async () => {
    db.user.findUnique.mockResolvedValue({ role: "ADMIN" });
    const rows = Array.from({ length: JOURNAL_PAGE_SIZE + 1 }, (_, i) => ({
      id: `ck${String(i).padStart(10, "0")}`,
      at: new Date(Date.UTC(2026, 11, 16, 10, 0, 0) - i * 1000),
      username: null,
      login: null,
      loginLength: null,
      method: "password",
      outcome: "ok",
      ip: null,
      userAgent: null,
    }));
    db.loginEvent.findMany.mockResolvedValue(rows);
    expect((await readLoginJournal("u-admin", parseJournalFilters({ page: "3" }))).more).toBe(true);
    expect((await readLoginJournal("u-admin", parseJournalFilters({ page: String(JOURNAL_MAX_PAGE) }))).more).toBe(false);
  });
});
