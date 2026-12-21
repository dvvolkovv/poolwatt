// Перечень каналов пишется по итогу отправки, а не по намерению.
//
// Повод прямой: до 21.12 пять мест дописывали в перечень «push», только потому
// что гейт открыт, а отправлять было нечем. Строка журнала при этом
// утверждала, что человеку сказали, — хуже, чем не сказать.

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { pushChannel } from "./send";

const ROOT = process.cwd();

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".next") continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (/\.(ts|tsx)$/.test(entry)) out.push(full);
  }
  return out;
}

const EMPTY = { sent: 0, failed: 0, revoked: 0, errors: [] };

describe("pushChannel", () => {
  it("называет канал, только если хоть одно устройство приняло", () => {
    expect(pushChannel({ ...EMPTY, sent: 1, skipped: null })).toEqual(["push"]);
  });

  it("закрытый гейт каналом не считается", () => {
    expect(pushChannel({ ...EMPTY, skipped: "gate-closed" })).toEqual([]);
  });

  it("устройств нет — канала нет", () => {
    expect(pushChannel({ ...EMPTY, skipped: "no-devices" })).toEqual([]);
  });

  it("неудачная отправка каналом не считается", () => {
    expect(pushChannel({ ...EMPTY, failed: 2, skipped: null, errors: ["…123456: 503"] })).toEqual(
      [],
    );
  });
});

describe("сторож: «push» в перечне каналов — только из pushChannel", () => {
  it("ни один файл не дописывает канал руками", () => {
    const offenders: string[] = [];
    for (const dir of ["src", "worker", "bot"]) {
      for (const file of walk(join(ROOT, dir))) {
        const rel = file.slice(ROOT.length + 1);
        if (rel.startsWith("src/lib/push/")) continue;
        if (/\.test\.(ts|tsx)$/.test(rel)) continue;
        const source = readFileSync(file, "utf8");
        // `channels.push("push")` и `channels = ["email", "push"]` — обе формы,
        // которыми канал приписывали, ничего не отправив.
        if (/channels\s*\.push\(\s*"push"\s*\)/.test(source)) offenders.push(`${rel}: push()`);
        if (/channels[^\n]*=\s*\[[^\]]*"push"/.test(source)) offenders.push(`${rel}: литерал`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("шесть мест зовут отправителя", () => {
    const callers = [
      "src/lib/exchange/asset-alerts.ts",
      "src/lib/work/work-order-service.ts",
      "src/lib/marketing/gift-mail.ts",
      "src/lib/emsp/session-deadlines.ts",
      "src/lib/emsp/oicp/inbound.ts",
      "src/lib/reservations/reservation-service.ts",
    ];
    for (const file of callers) {
      expect(readFileSync(join(ROOT, file), "utf8"), file).toMatch(/sendPushToUser/);
    }
  });
});
