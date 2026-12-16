// Общий замок бота — раздел 3 дополнения (ред. 6) от 2026-12-16.

import { describe, expect, it } from "vitest";
import { ClaudeLock } from "../lock";

describe("замок один на весь бот", () => {
  it("свободен, пока никто не взял", () => {
    const lock = new ClaudeLock();
    expect(lock.isBusy()).toBe(false);
    expect(lock.current()).toBeNull();
    expect(lock.busyMessage()).toBeNull();
  });

  it("второй взять не может — ни другой человек, ни задание", () => {
    const lock = new ClaudeLock();
    expect(lock.acquire({ kind: "owner", userId: 1 })).toBe(true);
    expect(lock.acquire({ kind: "owner", userId: 2 })).toBe(false);
    expect(lock.acquire({ kind: "task", taskId: "pong-1" })).toBe(false);
  });

  it("задание занимает замок так же, как человек", () => {
    const lock = new ClaudeLock();
    expect(lock.acquire({ kind: "task", taskId: "pong-1" })).toBe(true);
    expect(lock.acquire({ kind: "owner", userId: 1 })).toBe(false);
  });

  it("владельцу во время задания говорят, чем занято и как прервать", () => {
    const lock = new ClaudeLock();
    lock.acquire({ kind: "task", taskId: "pong-1" });
    expect(lock.busyMessage()).toBe(
      "Занят заданием pong-1; /cancel_task pong-1 — прервать.",
    );
  });

  it("во время сессии владельца сообщение прежнее", () => {
    const lock = new ClaudeLock();
    lock.acquire({ kind: "owner", userId: 7 });
    expect(lock.busyMessage()).toContain("/cancel");
    expect(lock.busyMessage()).not.toContain("заданием");
  });

  it("отпускает только тот, кто держал", () => {
    const lock = new ClaudeLock();
    lock.acquire({ kind: "task", taskId: "pong-1" });

    // Чужая попытка отпустить ничего не делает: иначе задание, закончившись,
    // открыло бы дверь сессии владельца, начавшейся следом.
    lock.release({ kind: "owner", userId: 1 });
    lock.release({ kind: "task", taskId: "другое" });
    expect(lock.isBusy()).toBe(true);

    lock.release({ kind: "task", taskId: "pong-1" });
    expect(lock.isBusy()).toBe(false);
  });

  it("отпустить свободный замок не ломает ничего", () => {
    const lock = new ClaudeLock();
    lock.release({ kind: "owner", userId: 1 });
    expect(lock.isBusy()).toBe(false);
  });
});
