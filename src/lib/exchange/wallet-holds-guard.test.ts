import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

// §17: у свободных кВт·ч одна правда — `kwhBalance − heldKwh`. Сторож держит
// две вещи, которые иначе разойдутся тихо:
//
// 1. Удержание кВт·ч пишут только те, кому положено. Лишний писатель означал
//    бы, что кто-то решает за матчер, сколько свободно.
// 2. Всякий, кто читает баланс кВт·ч кошелька, объяснил, зачем ему баланс, а
//    не свободное. Ошибка здесь не видна глазами: цифра просто больше, и
//    биржа обещает покупателю энергию, которую водитель уже сжёг.

const ROOT = join(__dirname, "..", "..", "..");

/**
 * Присваивание удержанию, по каждому упоминанию отдельно: берём то, что стоит
 * справа от `:` или `=`, и отличаем чтение от записи. Чтения ровно три вида —
 * `heldKwh: true` в `select`, `heldKwh: number | unknown` в описании типа и
 * `heldKwh: num(…)` в сборке вида кошелька. Всё остальное — запись.
 */
const OCCURRENCE = /heldKwh"?\s*[:=]\s*(.{0,12})/g;
const READ = /^(true\b|unknown\b|number\b|num\()/;

function writesHold(text: string): boolean {
  for (const match of text.matchAll(OCCURRENCE)) {
    if (!READ.test(match[1])) return true;
  }
  return false;
}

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

function sources(): string[] {
  return [...walk(join(ROOT, "src")), ...walk(join(ROOT, "worker"))]
    .filter((file) => /\.(ts|tsx)$/.test(file) && !/\.test\.(ts|tsx)$/.test(file))
    .filter((file) => !file.includes("__fixtures__"))
    .map((file) => relative(ROOT, file));
}

/**
 * Страницы и виджеты баланс показывают, а не тратят: им цифра приходит из
 * `readWallets`, где рядом уже стоят удержание и свободное. Сторож смотрит на
 * тех, кто решает, сколько можно потратить, — это службы и маршруты.
 */
function spenders(): string[] {
  return sources().filter(
    (file) =>
      !file.startsWith("src/components/") &&
      !(file.startsWith("src/app/") && !file.startsWith("src/app/api/")),
  );
}

/** Кто вправе менять удержание кВт·ч — и почему именно он. */
const HELD_WRITERS: { file: string; why: string }[] = [
  {
    file: "src/lib/exchange/wallet-holds.ts",
    why: "сами операции удержания и возврата, одним оператором с условием внутри",
  },
  {
    file: "src/lib/exchange/engine.ts",
    why: "подъём матчера пересчитывает удержания под принятую книгу (`adoptHolds`)",
  },
  {
    file: "src/lib/exchange/settlement-batch.ts",
    why: "расчёт снимает удержание той же транзакцией, что двигает партии",
  },
];

/**
 * Кто читает баланс кВт·ч кошелька — и зачем ему баланс, а не свободное.
 *
 * «Тратит» в этом списке быть не должно: всякий расход идёт через `freeKwh`.
 * Новая строка добавляется только с объяснением.
 */
const BALANCE_READERS: { file: string; why: string }[] = [
  { file: "src/lib/exchange/wallet-holds.ts", why: "считает свободное из баланса и удержания" },
  { file: "src/lib/exchange/gates.ts", why: "называет формулу свободного в описании выключателя §17" },
  { file: "src/lib/exchange/token-registry.ts", why: "ведёт сам баланс и сверяет его с партиями" },
  { file: "src/lib/exchange/engine.ts", why: "подъём считает удержания от баланса" },
  { file: "src/lib/exchange/settlement-batch.ts", why: "двигает сам баланс пачкой" },
  { file: "src/lib/exchange/charge.ts", why: "чистая функция водопада: баланс приходит параметром" },
  {
    file: "src/lib/exchange/interval-close-service.ts",
    why: "суточная сверка: сравнивает кэш баланса с партиями, свободное тут ни при чём",
  },
  { file: "src/lib/exchange/wallet-service.ts", why: "показывает кошелёк и его удержания" },
  { file: "src/lib/exchange/wallet-history.ts", why: "показывает историю" },
  { file: "src/lib/exchange/roaming-service.ts", why: "считает от свободного (`freeKwh`)" },
  { file: "src/lib/exchange/transfer-service.ts", why: "проверяет свободное (`freeKwh`)" },
  { file: "src/lib/marketing/grant-spend.ts", why: "платит подарок свободным (`freeKwh`)" },
  { file: "src/lib/privacy/export-service.ts", why: "выгрузка данных о себе: показывает как есть" },
  { file: "src/lib/cabinet/context.ts", why: "показывает кошелёк в кабинете" },
  { file: "src/lib/mobile/shell-context.ts", why: "показывает кошелёк в телефоне" },
];

describe("§17: одна правда о свободных кВт·ч", () => {
  it("удержание кВт·ч меняют только те, кому положено", () => {
    const offenders: string[] = [];
    for (const file of spenders()) {
      if (HELD_WRITERS.some((row) => row.file === file)) continue;
      const text = readFileSync(join(ROOT, file), "utf8");
      // Чтение поля (`heldKwh: true`, `freeKwh(wallet)`) никому не запрещено —
      // запрещено присваивание.
      if (writesHold(text)) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });

  it("каждый, кто читает баланс кВт·ч, сказал, зачем ему баланс", () => {
    const offenders: string[] = [];
    for (const file of spenders()) {
      if (BALANCE_READERS.some((row) => row.file === file)) continue;
      const text = readFileSync(join(ROOT, file), "utf8");
      if (/kwhBalance/.test(text)) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });

  // Сторож, который ничего не ловит, — не сторож. Правило проверяется на тех,
  // про кого заранее известно, что они пишут: если выражение перестанет
  // находить их, список исключений станет пустым обещанием.
  it("правило находит тех, кто правда пишет удержание", () => {
    for (const row of HELD_WRITERS) {
      const text = readFileSync(join(ROOT, row.file), "utf8");
      expect({ file: row.file, writes: writesHold(text) }).toEqual({
        file: row.file,
        writes: true,
      });
    }
  });

  it("у каждого исключения есть причина словами", () => {
    for (const row of [...HELD_WRITERS, ...BALANCE_READERS]) {
      expect(row.why.length).toBeGreaterThan(10);
    }
  });
});
