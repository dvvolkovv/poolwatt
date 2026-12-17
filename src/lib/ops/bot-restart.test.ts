// Перезапуск бота — ред. 7 §8.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { accessAuditRow } from "@/lib/audit/access-audit";
import {
  botRestartEntry,
  botRestartRefusal,
  parseBotRestartArgs,
  pm2RestartsFrom,
  restartWithoutRecord,
} from "./bot-restart";

const ok = { by: "dex-16", why: "ревью dex-53 «годится», коммит abc1234", osUser: "dv" };

describe("кто может перезапустить бота", () => {
  it("задание канала (pwtask) — никогда, даже со словами", () => {
    expect(botRestartRefusal({ ...ok, osUser: "pwtask" })).toMatch(/задание канала.*никогда/);
  });

  it("без «кто» и «основание» — нет", () => {
    expect(botRestartRefusal({ ...ok, by: "" })).toMatch(/--by/);
    expect(botRestartRefusal({ ...ok, why: " " })).toMatch(/--why.*ревью/);
  });

  it("от dv, с «кто» и основанием — да", () => {
    expect(botRestartRefusal(ok)).toBeNull();
  });
});

describe("CLAUDE.md: правило перезапуска владельца 17.12 на месте", () => {
  const doc = readFileSync(join(process.cwd(), "CLAUDE.md"), "utf8");
  const rules = doc.slice(doc.indexOf("## Правила бота"));

  it("только после ревью кода, только скриптом, из задания — никогда", () => {
    expect(rules).toMatch(/перезапускается только после ревью кода/);
    expect(rules).toMatch(/только скриптом\s+`scripts\/restart-bot\.ts`/);
    expect(rules).toMatch(/никогда — из задания канала/);
  });

  it("в рецепте Common ops нет голого pm2 restart poolwatt-bot", () => {
    const ops = doc.slice(doc.indexOf("## Common ops"), doc.indexOf("## Common ops") + 2000);
    expect(ops).not.toMatch(/^ssh [^\n]*pm2 restart [^\n]*poolwatt-bot/m);
    expect(ops).toMatch(/scripts\/restart-bot\.ts/);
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
    expect(row.after).toEqual({ by: ok.by, why: ok.why, ok: true, pm2Restarts: null });
  });

  it("две строки: «запрошен» с числом рестартов до, «выполнен» — удался ли и сколько стало (Б12)", async () => {
    const requested = await accessAuditRow(
      botRestartEntry(ok, { action: "bot.restart.requested", pm2RestartsBefore: 34 }),
    );
    expect(requested).toMatchObject({ action: "bot.restart.requested" });
    expect(requested.after).toEqual({ by: ok.by, why: ok.why, pm2RestartsBefore: 34 });
    const done = await accessAuditRow(botRestartEntry(ok, { action: "bot.restarted", ok: false, pm2Restarts: 34 }));
    expect(done.after).toMatchObject({ ok: false, pm2Restarts: 34 });
  });

  it("аргументы читаются парами", () => {
    expect(parseBotRestartArgs(["--by", "владелец", "--why", "правка"])).toEqual({ by: "владелец", why: "правка" });
    expect(parseBotRestartArgs(["--by", "--why", "x"])).toEqual({ by: undefined, why: "x" });
  });

  it("скрипт: «запрошен» — до pm2 restart, «выполнен» — после", () => {
    const text = readFileSync(join(process.cwd(), "scripts/restart-bot.ts"), "utf8");
    const requested = text.indexOf('action: "bot.restart.requested"');
    const restart = text.indexOf('execFileSync("pm2", ["restart"');
    const done = text.indexOf('action: "bot.restarted"');
    expect(requested).toBeGreaterThan(0);
    expect(restart).toBeGreaterThan(requested);
    expect(done).toBeGreaterThan(restart);
  });

  it("CLAUDE.md: рецепт выкладки не кончается перезапуском бота", () => {
    const doc = readFileSync(join(process.cwd(), "CLAUDE.md"), "utf8");
    const deploy = doc.slice(doc.indexOf("## Deploy & push"), doc.indexOf("**Never push from the laptop.**"));
    expect(deploy).not.toMatch(/pm2 restart poolwatt-bot/);
  });
});

describe("сверка при старте бота (Б12)", () => {
  const jlist = (n: unknown) =>
    JSON.stringify([
      { name: "poolwatt-web", pm2_env: { restart_time: 223, SECRET: "не читается" } },
      { name: "poolwatt-bot", pm2_env: { restart_time: n } },
    ]);

  it("счётчик pm2 — только у poolwatt-bot, мусор — null", () => {
    expect(pm2RestartsFrom(jlist(35))).toBe(35);
    expect(pm2RestartsFrom(jlist("35"))).toBeNull();
    expect(pm2RestartsFrom("не json")).toBeNull();
    expect(pm2RestartsFrom("[]")).toBeNull();
  });

  it("сошлось с «выполнен» или с «запрошен» + 1 — тревоги нет", () => {
    expect(restartWithoutRecord(35, { action: "bot.restarted", details: { pm2Restarts: 35 } })).toBeNull();
    expect(restartWithoutRecord(35, { action: "bot.restart.requested", details: { pm2RestartsBefore: 34 } })).toBeNull();
  });

  it("рестартов больше, чем по журналу, — тревога «без строки журнала»", () => {
    expect(restartWithoutRecord(37, { action: "bot.restarted", details: { pm2Restarts: 35 } })).toMatchObject({
      kind: "more",
      text: expect.stringMatching(/без строки журнала.*37.*35/),
    });
  });

  it("меньше — счётчик сброшен; строк нет — сказать один раз, что сверки ещё нет", () => {
    expect(restartWithoutRecord(2, { action: "bot.restarted", details: { pm2Restarts: 35 } })).toMatchObject({
      kind: "less",
      text: expect.stringMatching(/меньше/),
    });
    expect(restartWithoutRecord(35, null)).toMatchObject({
      kind: "no-rows",
      text: expect.stringMatching(/строк bot\.restart\.\* в журнале нет/),
    });
  });

  it("pm2 не ответил — молчим, а не тревожим", () => {
    expect(restartWithoutRecord(null, null)).toBeNull();
  });
});
