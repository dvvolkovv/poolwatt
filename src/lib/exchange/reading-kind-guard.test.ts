import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

// §30, US-27: у показаний появился вид — выработка и собственное потребление
// дома. С этого дня **каждое** чтение показаний обязано сказать, какой вид оно
// читает.
//
// Повод у сторожа не теоретический: 18.12, в тот же день, пульт станции на
// минуту начал складывать потребление с выработкой и показал дом, который
// выработал вдвое больше, чем на самом деле. Такую ошибку не видно глазами —
// цифра просто больше, — поэтому её ловит тест, а не внимательность.

const ROOT = join(__dirname, "..", "..", "..");
const READER = /meterReading\.(findMany|aggregate|count|groupBy|findFirst|findFirstOrThrow)\(/g;

/** Сколько строк после вызова считается его телом. */
const BODY_LINES = 18;

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".next" || entry.startsWith(".")) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

/**
 * Чтения, которым вид не нужен, — с причиной у каждого.
 *
 * `telemetry-service` читает показание по уникальному ключу, в который вид уже
 * входит. `interval-close-service` закрывает интервал по партиям, а не по
 * показаниям. Новое место в этот список добавляется только с объяснением,
 * почему ему всё равно, выработка это или потребление.
 */
const ALLOWED: { file: string; why: string }[] = [
  {
    file: "src/lib/exchange/telemetry-service.ts",
    why: "ищет показание по уникальному ключу, в котором вид уже есть",
  },
  {
    file: "src/app/[locale]/me/listing/[companyId]/assets/[assetId]/page.tsx",
    why: "список аномалий показывает оба канала намеренно: подозрительное потребление тоже надо видеть, и ничего не суммирует",
  },
];

describe("§30 US-27: чтение показаний всегда называет вид", () => {
  it("каждое чтение `MeterReading` фильтрует по kind", () => {
    const files = [...walk(join(ROOT, "src")), ...walk(join(ROOT, "worker"))]
      .filter((file) => /\.(ts|tsx)$/.test(file) && !/\.test\.(ts|tsx)$/.test(file))
      .map((file) => relative(ROOT, file));

    const offenders: string[] = [];
    for (const file of files) {
      if (ALLOWED.some((row) => row.file === file)) continue;
      const text = readFileSync(join(ROOT, file), "utf8");
      const lines = text.split("\n");
      for (let i = 0; i < lines.length; i += 1) {
        READER.lastIndex = 0;
        if (!READER.test(lines[i])) continue;
        const body = lines.slice(i, i + BODY_LINES).join("\n");
        if (!/\bkind:/.test(body)) offenders.push(`${file}:${i + 1}`);
      }
    }

    expect(offenders).toEqual([]);
  });

  it("у каждого исключения записана причина", () => {
    for (const row of ALLOWED) {
      expect(row.why.trim().length, row.file).toBeGreaterThan(10);
      expect(() => readFileSync(join(ROOT, row.file), "utf8")).not.toThrow();
    }
  });
});
