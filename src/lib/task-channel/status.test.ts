// Состояния, отчёт и выключатель — раздел 7 дополнения (ред. 6) от 2026-12-16.

import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TaskOutbox, canTransition, isFinal, outboxPaths, type TaskState } from "./status";
import { ChannelSwitch } from "./switch";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pwt-outbox-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const ALL: TaskState[] = [
  "accepted",
  "queued",
  "running",
  "done",
  "refused",
  "timeout",
  "failed",
  "cancelled",
  "needs-manual",
];

describe("переходы состояний", () => {
  it("задание начинается с accepted или сразу с refused", () => {
    expect(canTransition(null, "accepted")).toBe(true);
    expect(canTransition(null, "refused")).toBe(true);
    for (const state of ALL.filter((s) => s !== "accepted" && s !== "refused")) {
      expect(canTransition(null, state)).toBe(false);
    }
  });

  it("правильный путь проходит целиком", () => {
    expect(canTransition("accepted", "queued")).toBe(true);
    expect(canTransition("queued", "running")).toBe(true);
    expect(canTransition("running", "done")).toBe(true);
  });

  it("из running можно в каждый из пяти исходов", () => {
    for (const state of ["done", "timeout", "failed", "cancelled", "needs-manual"] as TaskState[]) {
      expect(canTransition("running", state)).toBe(true);
    }
  });

  it("из конечного состояния — никуда", () => {
    for (const final of ALL.filter(isFinal)) {
      for (const state of ALL) {
        expect(canTransition(final, state)).toBe(false);
      }
    }
  });

  it("через ступень не прыгают: accepted → running запрещён", () => {
    expect(canTransition("accepted", "running")).toBe(false);
    expect(canTransition("queued", "done")).toBe(false);
  });

  it("отказ бывает до запуска, но не после", () => {
    expect(canTransition("accepted", "refused")).toBe(true);
    expect(canTransition("queued", "refused")).toBe(true);
    expect(canTransition("running", "refused")).toBe(false);
  });
});

describe("outbox", () => {
  it("статус пишется файлом с правами 600", () => {
    const outbox = new TaskOutbox(root);
    expect(outbox.write({ id: "t-1", state: "accepted", at: "2026-12-16T10:00:00Z" })).toBe(true);
    const { status } = outboxPaths(root, "t-1");
    expect(existsSync(status)).toBe(true);
    expect(statSync(status).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(status, "utf8"))).toMatchObject({
      id: "t-1",
      state: "accepted",
    });
  });

  it("временного файла после записи не остаётся", () => {
    const outbox = new TaskOutbox(root);
    outbox.write({ id: "t-1", state: "accepted", at: "x" });
    expect(existsSync(`${outboxPaths(root, "t-1").status}.tmp`)).toBe(false);
  });

  it("запрещённый переход не пишется вовсе", () => {
    const outbox = new TaskOutbox(root);
    outbox.write({ id: "t-1", state: "accepted", at: "x" });
    outbox.write({ id: "t-1", state: "queued", at: "x" });
    outbox.write({ id: "t-1", state: "running", at: "x" });
    outbox.write({ id: "t-1", state: "done", at: "x", exitCode: 0 });

    // «Ещё раз done» и «теперь refused» — оба отклонены, и файл остался тем же.
    expect(outbox.write({ id: "t-1", state: "refused", at: "y", reason: "передумали" })).toBe(false);
    const saved = JSON.parse(readFileSync(outboxPaths(root, "t-1").status, "utf8"));
    expect(saved.state).toBe("done");
    expect(saved.reason).toBeUndefined();
  });

  it("итоговый текст лежит рядом и тоже 600", () => {
    const outbox = new TaskOutbox(root);
    outbox.writeReport("t-1", "Сделал: сказал pong.");
    const { report } = outboxPaths(root, "t-1");
    expect(readFileSync(report, "utf8")).toBe("Сделал: сказал pong.\n");
    expect(statSync(report).mode & 0o777).toBe(0o600);
  });

  it("каждое задание — своя пара файлов", () => {
    const outbox = new TaskOutbox(root);
    outbox.write({ id: "a", state: "accepted", at: "x" });
    outbox.write({ id: "b", state: "refused", at: "x", reason: "нет подписи" });
    expect(JSON.parse(readFileSync(outboxPaths(root, "a").status, "utf8")).state).toBe("accepted");
    expect(JSON.parse(readFileSync(outboxPaths(root, "b").status, "utf8")).state).toBe("refused");
  });
});

describe("выключатель", () => {
  it("по умолчанию канал включён", () => {
    expect(new ChannelSwitch(ChannelSwitch.pathFor(root)).isEnabled()).toBe(true);
  });

  it("выключение переживает перезапуск процесса", () => {
    const path = ChannelSwitch.pathFor(root);
    new ChannelSwitch(path).set(false);
    // Новый объект — как новый процесс после pm2 restart.
    expect(new ChannelSwitch(path).isEnabled()).toBe(false);
    new ChannelSwitch(path).set(true);
    expect(new ChannelSwitch(path).isEnabled()).toBe(true);
  });
});
