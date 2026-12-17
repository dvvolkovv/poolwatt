// Сверка рестартов при старте бота — ревью 7b (dex-53, 16.12), Б12.
//
// pm2 и клиент базы подменены: тест не зовёт pm2 и не ходит в базу. Проверяется
// одно: о пустом журнале — один раз за всё время, о расхождении — каждый раз.

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  restarts: 35 as number,
  last: null as null | { action: string; after: Record<string, unknown> },
}));

vi.mock("node:child_process", () => ({
  execFile: (_cmd: string, _args: string[], _opts: unknown, cb: (e: Error | null, v: { stdout: string }) => void) =>
    cb(null, { stdout: JSON.stringify([{ name: "poolwatt-bot", pm2_env: { restart_time: state.restarts } }]) }),
}));

vi.mock("@prisma/client", () => ({
  PrismaClient: class {
    auditLog = { findFirst: async () => state.last };
    async $disconnect() {}
  },
}));

import { checkRestartRecord, noRowsMarker } from "../restart-check";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "restart-check-"));
  state.restarts = 35;
  state.last = null;
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("сверка рестартов при старте бота", () => {
  it("строк в журнале нет — владельцу один раз, дальше молчок", async () => {
    const notify = vi.fn(async (_text: string) => {});
    await checkRestartRecord(root, notify, () => {});
    await checkRestartRecord(root, notify, () => {});
    await checkRestartRecord(root, notify, () => {});
    expect(notify).toHaveBeenCalledTimes(1);
    expect(existsSync(noRowsMarker(root))).toBe(true);
  });

  it("расхождение — каждый раз, отметка о пустом журнале на него не влияет", async () => {
    const notify = vi.fn(async (_text: string) => {});
    state.last = { action: "bot.restarted", after: { pm2Restarts: 33 } };
    await checkRestartRecord(root, notify, () => {});
    await checkRestartRecord(root, notify, () => {});
    expect(notify).toHaveBeenCalledTimes(2);
    expect(String(notify.mock.calls[0][0])).toMatch(/без строки журнала/);
  });

  it("сошлось — ни слова владельцу", async () => {
    const notify = vi.fn(async (_text: string) => {});
    state.last = { action: "bot.restart.requested", after: { pm2RestartsBefore: 34 } };
    await checkRestartRecord(root, notify, () => {});
    expect(notify).not.toHaveBeenCalled();
  });
});
