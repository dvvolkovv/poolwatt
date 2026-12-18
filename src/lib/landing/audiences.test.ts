// Главный тест здесь — не поведение, а то, что ни одна кнопка «войти» на
// лендинге не ведёт в 404 и ни одна аудитория не осталась без строк.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  LANDING_AUDIENCES,
  LANDING_SECTIONS,
  audienceHref,
} from "./audiences";

const APP_DIR = join(process.cwd(), "src", "app", "[locale]");
const MESSAGES = join(process.cwd(), "messages");

/** Путь из списка → файл страницы на диске. `/` — это сам `[locale]`. */
function pageFileFor(href: string): string {
  const segments = href.split("/").filter(Boolean);
  return join(APP_DIR, ...segments, "page.tsx");
}

function messages(locale: string): Record<string, unknown> {
  return JSON.parse(readFileSync(join(MESSAGES, `${locale}.json`), "utf8"));
}

function at(tree: unknown, path: string): unknown {
  return path
    .split(".")
    .reduce<unknown>(
      (node, part) =>
        node && typeof node === "object"
          ? (node as Record<string, unknown>)[part]
          : undefined,
      tree,
    );
}

describe("LANDING_AUDIENCES", () => {
  it("семь аудиторий ТЗ, ни одной сверх", () => {
    expect(LANDING_AUDIENCES.map((a) => a.key)).toEqual([
      "producers",
      "households",
      "stationOwners",
      "installers",
      "drivers",
      "utilities",
      "investors",
    ]);
  });

  it("каждая кнопка ведёт на страницу, которая есть на диске", () => {
    const dead = LANDING_AUDIENCES.filter((a) => !a.href.startsWith("#"))
      .filter((a) => !existsSync(pageFileFor(a.href)))
      .map((a) => `${a.key} → ${a.href}`);
    expect(dead).toEqual([]);
  });

  it("якорь ведёт на блок, который на лендинге есть", () => {
    const anchors = LANDING_AUDIENCES.filter((a) => a.href.startsWith("#")).map(
      (a) => a.href.slice(1),
    );
    for (const anchor of anchors) {
      expect(LANDING_SECTIONS).toContain(anchor);
    }
  });

  it("адреса без языка и без повторов", () => {
    for (const a of LANDING_AUDIENCES) {
      if (a.href.startsWith("#")) continue;
      expect(a.href.startsWith("/")).toBe(true);
      expect(a.href).not.toMatch(/^\/(ru|sk|en|de|uk|pl)(\/|$)/);
    }
    const keys = LANDING_AUDIENCES.map((a) => a.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("у каждой аудитории есть заголовок, выгода и надпись на кнопке на трёх языках", () => {
    for (const locale of ["en", "ru", "sk"]) {
      const tree = messages(locale);
      for (const a of LANDING_AUDIENCES) {
        for (const field of ["title", "benefit", "cta"]) {
          const value = at(tree, `home.audiences.${a.key}.${field}`);
          expect(
            typeof value === "string" && value.length > 0,
            `${locale}: home.audiences.${a.key}.${field}`,
          ).toBe(true);
        }
      }
    }
  });

  it("у каждого блока лендинга есть заголовок на трёх языках", () => {
    for (const locale of ["en", "ru", "sk"]) {
      const tree = messages(locale);
      for (const section of LANDING_SECTIONS) {
        const value = at(tree, `home.sections.${section}.title`);
        expect(
          typeof value === "string" && value.length > 0,
          `${locale}: home.sections.${section}.title`,
        ).toBe(true);
      }
    }
  });
});

describe("audienceHref", () => {
  it("подставляет язык пути и не трогает якорь", () => {
    expect(audienceHref("ru", "/me/listing")).toBe("/ru/me/listing");
    expect(audienceHref("sk", "/")).toBe("/sk");
    expect(audienceHref("ru", "#energy-map")).toBe("#energy-map");
  });
});
