// Два сторожа вокруг хранения роуминга. Оба проверяют не поведение, а
// договорённости, которые легко нарушить правкой в соседнем файле.

import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { HUB_MESSAGE_RETENTION_YEARS } from "./hub-journal";
import type { RoamingSessionState } from "./session-state";

const ROOT = path.resolve(__dirname, "..", "..", "..");

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".next" || entry === ".git") continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

describe("перечень состояний сеанса", () => {
  it("enum базы и тип машины состояний совпадают", () => {
    // Расхождение означало бы состояние, в которое можно попасть, но нельзя
    // записать, — или строку в базе, которой машина не знает.
    const schema = readFileSync(path.join(ROOT, "prisma", "schema.prisma"), "utf8");
    const block = /enum RoamingSessionStatus \{([^}]+)\}/.exec(schema);
    expect(block).not.toBeNull();

    const fromSchema = block![1]
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith("//") && !line.startsWith("///"));

    const fromType: RoamingSessionState[] = [
      "STARTING",
      "CHARGING",
      "STOPPING",
      "COMPLETED",
      "SETTLED",
      "PAYMENT_DUE",
      "FAILED",
    ];

    expect([...fromSchema].sort()).toEqual([...fromType].sort());
  });
});

describe("журнал сообщений хаба", () => {
  it("хранится не меньше десяти лет", () => {
    expect(HUB_MESSAGE_RETENTION_YEARS).toBeGreaterThanOrEqual(10);
  });

  it("ни один код не удаляет строки журнала", () => {
    // ТЗ требует хранения не менее 10 лет, и уборки у журнала нет ни одной.
    // Исключения два, и оба — проверки, убирающие за собой: сами тесты и
    // нагрузочная проба. Проба с записью отказывает вне `*test*`-базы (ключа
    // `--force` у неё нет), а убирает только строки своего `hubId`
    // `load-probe-*`. Не убирать их нельзя: проба доступности читает журнал
    // по всем хабам, и оставленные строки перекосили бы её следующий замер.
    const PROBES = new Set([path.join(ROOT, "scripts/load-roaming.ts")]);
    const offenders = [
      ...walk(path.join(ROOT, "src")),
      ...walk(path.join(ROOT, "worker")),
      ...walk(path.join(ROOT, "bot")),
      ...walk(path.join(ROOT, "scripts")),
    ].filter((file) => {
      if (/\.test\.tsx?$/.test(file)) return false;
      if (PROBES.has(file)) return false;
      const text = readFileSync(file, "utf8");
      return /hubMessage\s*\.\s*delete(Many)?\s*\(/.test(text);
    });

    expect(offenders).toEqual([]);
  });
});
