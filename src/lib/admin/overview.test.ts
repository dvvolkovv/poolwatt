import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { ADMIN_SECTIONS, readAdminQueues, type AdminSection } from "./overview";

const APP_DIR = join(process.cwd(), "src", "app", "[locale]");
const PREFIX = "test_adminoverview_";

function pageFileFor(href: string): string {
  return join(APP_DIR, ...href.split("/").filter(Boolean), "page.tsx");
}

function messages(locale: string): Record<string, unknown> {
  return JSON.parse(
    readFileSync(join(process.cwd(), "messages", `${locale}.json`), "utf8"),
  );
}

function sectionStrings(locale: string): Record<string, { title?: string; hint?: string }> {
  const m = messages(locale) as {
    adminOverview?: { section?: Record<string, { title?: string; hint?: string }> };
  };
  return m.adminOverview?.section ?? {};
}

describe("ADMIN_SECTIONS", () => {
  it("каждый раздел ведёт на страницу, которая есть на диске", () => {
    const dead = ADMIN_SECTIONS.filter(
      (s: AdminSection) => !existsSync(pageFileFor(s.href)),
    ).map((s) => s.key);
    expect(dead).toEqual([]);
  });

  it("ключи и адреса не повторяются", () => {
    const keys = ADMIN_SECTIONS.map((s) => s.key);
    expect(new Set(keys).size).toBe(keys.length);
    const hrefs = ADMIN_SECTIONS.map((s) => s.href);
    expect(new Set(hrefs).size).toBe(hrefs.length);
  });

  // Оглавление, забывшее раздел, хуже отсутствия оглавления: человек решит,
  // что раздела нет. Боковое меню админки и эта страница обязаны знать одно
  // и то же.
  it("боковое меню админки и оглавление знают одни и те же разделы", () => {
    const layout = readFileSync(
      join(APP_DIR, "admin", "layout.tsx"),
      "utf8",
    );
    // Только адреса ссылок: простой поиск «/admin/...» по тексту файла
    // ловил ещё и путь импорта (`@/lib/admin/access`).
    const inMenu = new Set(
      [...layout.matchAll(/`\/\$\{locale\}(\/admin\/[a-z-]+)`/g)].map((m) => m[1]),
    );
    expect([...inMenu].sort()).toEqual(ADMIN_SECTIONS.map((s) => s.href).sort());
  });

  it("у каждого раздела есть название и подпись по-русски и по-английски", () => {
    for (const locale of ["ru", "en"]) {
      const strings = sectionStrings(locale);
      for (const section of ADMIN_SECTIONS) {
        expect(strings[section.key]?.title, `${locale}/${section.key}/title`).toBeTruthy();
        expect(strings[section.key]?.hint, `${locale}/${section.key}/hint`).toBeTruthy();
      }
    }
  });
});

describe("readAdminQueues", () => {
  let ownerId: string;

  async function cleanup() {
    await prisma.company.deleteMany({ where: { legalName: { startsWith: PREFIX } } });
    await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
  }

  beforeAll(async () => {
    await cleanup();
    ownerId = (
      await prisma.user.create({ data: { username: PREFIX + "owner", passwordHash: "x" } })
    ).id;
  });

  afterAll(cleanup);

  it("считает только то, что ждёт решения", async () => {
    const before = await readAdminQueues();

    await prisma.company.create({
      data: {
        legalName: PREFIX + "waiting",
        country: "CH",
        regNumber: PREFIX + "r1",
        type: "PRODUCER",
        ownerUserId: ownerId,
        applications: { create: { status: "SUBMITTED", submittedAt: new Date() } },
      },
    });
    await prisma.company.create({
      data: {
        legalName: PREFIX + "decided",
        country: "CH",
        regNumber: PREFIX + "r2",
        type: "PRODUCER",
        ownerUserId: ownerId,
        applications: { create: { status: "APPROVED", decidedAt: new Date() } },
      },
    });

    const after = await readAdminQueues();
    expect(after.listings - before.listings).toBe(1);
  });

  it("у каждой очереди есть число, а не undefined", async () => {
    const queues = await readAdminQueues();
    for (const section of ADMIN_SECTIONS) {
      if (!section.queue) continue;
      expect(typeof queues[section.queue], section.key).toBe("number");
    }
  });
});
