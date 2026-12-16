// Перезапуск бота — ред. 7 §8.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { accessAuditRow } from "@/lib/audit/access-audit";
import { botRestartEntry, botRestartRefusal, parseBotRestartArgs } from "./bot-restart";

const ok = { by: "владелец в Telegram", why: "новый тайм-аут", osUser: "dv" };

describe("кто может перезапустить бота", () => {
  it("задание канала (pwtask) — никогда, даже со словами", () => {
    expect(botRestartRefusal({ ...ok, osUser: "pwtask" })).toMatch(/задание канала/);
  });

  it("без «кто» и «почему» — нет", () => {
    expect(botRestartRefusal({ ...ok, by: "" })).toMatch(/--by/);
    expect(botRestartRefusal({ ...ok, why: " " })).toMatch(/--why/);
  });

  it("от dv, со словом и причиной — да", () => {
    expect(botRestartRefusal(ok)).toBeNull();
  });
});

describe("строка bot.restarted", () => {
  it("кто, когда, почему", async () => {
    const row = await accessAuditRow(botRestartEntry(ok));
    expect(row).toMatchObject({
      actor: "script:restart-bot@dv",
      action: "bot.restarted",
      entity: "Process",
      entityId: "poolwatt-bot",
      ip: null,
    });
    expect(row.after).toEqual({ by: ok.by, why: ok.why });
  });

  it("аргументы читаются парами", () => {
    expect(parseBotRestartArgs(["--by", "владелец", "--why", "правка"])).toEqual({ by: "владелец", why: "правка" });
    expect(parseBotRestartArgs(["--by", "--why", "x"])).toEqual({ by: undefined, why: "x" });
  });

  it("скрипт пишет журнал раньше, чем зовёт pm2", () => {
    const text = readFileSync(join(process.cwd(), "scripts/restart-bot.ts"), "utf8");
    const audit = text.indexOf("writeAccessAudit(prisma");
    const pm2 = text.indexOf('execFileSync("pm2"');
    expect(audit).toBeGreaterThan(0);
    expect(pm2).toBeGreaterThan(audit);
  });

  it("CLAUDE.md: рецепт выкладки не кончается перезапуском бота", () => {
    const doc = readFileSync(join(process.cwd(), "CLAUDE.md"), "utf8");
    const deploy = doc.slice(doc.indexOf("## Deploy & push"), doc.indexOf("**Never push from the laptop.**"));
    expect(deploy).not.toMatch(/pm2 restart poolwatt-bot/);
  });
});
