// Наблюдатель канала — разделы 3, 7 и 8 дополнения (ред. 6) от 2026-12-16.
//
// Здесь проверяется то, ради чего внешний мир вынесен в зависимости: общий
// замок, тайм-аут, отмена, выключатель, все переходы состояний, работа при
// недоступном Telegram и «процесс pwtask остался после сессии».

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { InvalidNames, archiveTask, doneDirFor } from "./archive";
import { taskPaths } from "./intake";
import { SeenJournal } from "./seen";
import { TaskOutbox, outboxPaths } from "./status";
import { TaskChannel, sessionOutcomeFromClose, type ChannelDeps, type SessionOutcome } from "./observer";

const NAMESPACE = "poolwatt-task";
const NOW = new Date("2026-12-16T10:00:00.000Z");

let root: string;
let tasks: string;
let allowedSigners: string;
let signKey: string;
let deps: ChannelDeps;
let notified: string[];
/** Ред. 8б: развёрнутый итог — второй аргумент notify; без него — та же шапка. */
let notifiedFull: string[];
let logged: string[];
let lockedBy: string | null;
let sessionArgs: Parameters<ChannelDeps["runSession"]>[0][];
let outcome: SessionOutcome;
let leftover: string[];

function header(over: Record<string, string> = {}): string {
  const base: Record<string, string> = {
    "poolwatt-task": "1",
    id: "pong-1",
    issued: "2026-12-16T09:55:00Z",
    expires: "2026-12-16T21:55:00Z",
    nonce: "0123456789abcdef0123456789abcdef",
    from: "trientes",
    "timeout-min": "30",
    session: "new",
    "owner-yes": "—",
    deploy: "—",
  };
  return (
    Object.entries({ ...base, ...over })
      .map(([k, v]) => `${k}: ${v}`)
      .join("\n") + "\n\nСкажи «pong» и закончи.\n"
  );
}

function place(fileId: string, body: string): void {
  const { task, sig } = taskPaths(tasks, fileId);
  writeFileSync(task, body);
  const copy = `${task}.tosign`;
  writeFileSync(copy, body);
  execFileSync("ssh-keygen", ["-Y", "sign", "-f", signKey, "-n", NAMESPACE, copy], {
    stdio: "ignore",
  });
  writeFileSync(sig, readFileSync(`${copy}.sig`));
  rmSync(copy);
  rmSync(`${copy}.sig`);
}

function statusOf(id: string): Record<string, unknown> {
  return JSON.parse(readFileSync(outboxPaths(root, id).status, "utf8"));
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pwt-observer-"));
  tasks = join(root, "inbox", "tasks");
  mkdirSync(tasks, { recursive: true });

  signKey = join(root, "trientes");
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", "trientes", "-f", signKey]);
  const pub = readFileSync(`${signKey}.pub`, "utf8").trim().split(" ").slice(0, 2).join(" ");
  allowedSigners = join(root, "allowed_signers");
  writeFileSync(allowedSigners, `trientes namespaces="${NAMESPACE}" ${pub} ${NAMESPACE}\n`);

  notified = [];
  notifiedFull = [];
  logged = [];
  lockedBy = null;
  sessionArgs = [];
  leftover = [];
  outcome = {
    exitCode: 0,
    finalText: "pong",
    claudeSessionId: "сессия-задания",
    timedOut: false,
    cancelled: false,
  };

  deps = {
    root,
    tasksDir: tasks,
    allowedSigners,
    principal: "trientes",
    namespace: NAMESPACE,
    seen: new SeenJournal(SeenJournal.pathFor(root)),
    outbox: new TaskOutbox(root),
    now: () => NOW,
    isEnabled: () => true,
    listTaskIds: () =>
      readdirSync(tasks)
        .filter((f) => f.endsWith(".task.md"))
        .map((f) => f.replace(/\.task\.md$/, "")),
    lockIsBusy: () => lockedBy !== null,
    acquireLock: (taskId) => {
      if (lockedBy) return false;
      lockedBy = taskId;
      return true;
    },
    releaseLock: (taskId) => {
      if (lockedBy === taskId) lockedBy = null;
    },
    runSession: async (args) => {
      sessionArgs.push(args);
      return outcome;
    },
    killPwtask: async () => {},
    pwtaskProcessesLeft: async () => leftover,
    notify: async (text, full) => {
      notified.push(text);
      notifiedFull.push(full ?? text);
    },
    log: (line) => logged.push(line),
    archive: (id) => {
      archiveTask(root, tasks, id);
    },
    firstInvalidName: (name) => new InvalidNames(InvalidNames.pathFor(root)).firstTime(name),
  };
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("удачный проход", () => {
  it("задание проходит путь accepted → queued → running → done", async () => {
    place("pong-1", header());
    const channel = new TaskChannel(deps);
    expect(await channel.tick()).toEqual({ id: "pong-1", state: "done" });

    const status = statusOf("pong-1");
    expect(status).toMatchObject({
      id: "pong-1",
      state: "done",
      exitCode: 0,
      claudeSessionId: "сессия-задания",
    });
    expect(status.startedAt).toBeTruthy();
    expect(status.endedAt).toBeTruthy();
    expect(readFileSync(outboxPaths(root, "pong-1").report, "utf8")).toBe("pong\n");
  });

  it("владельцу — одно сообщение на задание: итог с первой строкой, без «принято»", async () => {
    place("pong-1", header());
    await new TaskChannel(deps).tick();
    await Promise.resolve();
    // Ред. 8б: шапка — одна строка, как прежде; развёрнутое — отдельным аргументом.
    expect(notified).toEqual(["Задание Trientes pong-1 («Скажи «pong» и закончи.»): done"]);
    expect(notifiedFull).toEqual(["Задание Trientes pong-1 («Скажи «pong» и закончи.»): done\n\npong"]);
  });

  it("решённая пара уходит из очереди в inbox/tasks-done/<id>/ — переносом", async () => {
    place("pong-1", header());
    await new TaskChannel(deps).tick();
    expect(readdirSync(tasks)).toEqual([]);
    expect(readdirSync(doneDirFor(root, "pong-1")).sort()).toEqual([
      "pong-1.task.md",
      "pong-1.task.md.sig",
    ]);
  });

  it("сессия получает преамбулу перед текстом задания", async () => {
    place("pong-1", header());
    await new TaskChannel(deps).tick();
    expect(sessionArgs).toHaveLength(1);
    expect(sessionArgs[0].prompt).toMatch(/^Задание каналом Trientes, подпись проверена, id pong-1/);
    expect(sessionArgs[0].prompt).toContain("Скажи «pong»");
    expect(sessionArgs[0].timeoutMs).toBe(30 * 60_000);
  });

  it("замок отпускается — следующее задание проходит", async () => {
    place("pong-1", header());
    const channel = new TaskChannel(deps);
    await channel.tick();
    expect(lockedBy).toBeNull();
    expect(channel.running()).toBeNull();
  });

  it("нет заданий — обход ничего не делает", async () => {
    expect(await new TaskChannel(deps).tick()).toBeNull();
  });

  it("неполная пара не берётся", async () => {
    writeFileSync(taskPaths(tasks, "half").task, header({ id: "half" }));
    expect(await new TaskChannel(deps).tick()).toBeNull();
  });
});

describe("общий замок", () => {
  it("пока идёт сессия владельца, задание ждёт в queued", async () => {
    lockedBy = "owner";
    place("pong-1", header());
    const channel = new TaskChannel(deps);
    expect(await channel.tick()).toEqual({ id: "pong-1", state: "queued" });
    expect(statusOf("pong-1").state).toBe("queued");
    expect(sessionArgs).toHaveLength(0);
  });

  it("дождавшееся замка задание идёт, а не отклоняется как повтор", async () => {
    lockedBy = "owner";
    place("pong-1", header());
    const channel = new TaskChannel(deps);
    expect(await channel.tick()).toEqual({ id: "pong-1", state: "queued" });
    expect(await channel.tick()).toEqual({ id: "pong-1", state: "queued" });
    lockedBy = null;
    expect(await channel.tick()).toEqual({ id: "pong-1", state: "done" });
    expect(sessionArgs).toHaveLength(1);
    expect(logged.filter((l) => l.includes("ждёт"))).toHaveLength(1);
  });

  it("задание держит замок своим именем, пока идёт", async () => {
    place("pong-1", header());
    deps.runSession = async (args) => {
      sessionArgs.push(args);
      expect(lockedBy).toBe("pong-1");
      return outcome;
    };
    await new TaskChannel(deps).tick();
    expect(sessionArgs).toHaveLength(1);
  });
});

describe("тайм-аут, отмена и отказ", () => {
  it("тайм-аут — состояние timeout и названный срок", async () => {
    place("pong-1", header({ "timeout-min": "5" }));
    outcome = { ...outcome, timedOut: true, exitCode: 143 };
    const result = await new TaskChannel(deps).tick();
    expect(result).toMatchObject({ state: "timeout" });
    expect(statusOf("pong-1").reason).toContain("5 мин");
  });

  it("отмена до запуска — задание не запускается вовсе", async () => {
    place("pong-1", header());
    const channel = new TaskChannel(deps);
    channel.cancel("pong-1");
    expect(await channel.tick()).toMatchObject({ state: "cancelled" });
    expect(sessionArgs).toHaveLength(0);
  });

  it("отмена во время сессии — состояние cancelled", async () => {
    place("pong-1", header());
    outcome = { ...outcome, cancelled: true };
    expect(await new TaskChannel(deps).tick()).toMatchObject({ state: "cancelled" });
  });

  it("ненулевой код выхода — failed", async () => {
    place("pong-1", header());
    outcome = { ...outcome, exitCode: 2 };
    expect(await new TaskChannel(deps).tick()).toMatchObject({ state: "failed" });
    expect(statusOf("pong-1").reason).toContain("код выхода 2");
  });

  // Ред. 8: проба 20261216T1451Z-135ffe после pkill ушла в done с кодом 0.
  it("убита SIGKILL без тайм-аута — failed с именем сигнала, не done", async () => {
    place("pong-1", header());
    outcome = { ...outcome, exitCode: -1, signal: "SIGKILL" };
    expect(await new TaskChannel(deps).tick()).toMatchObject({ state: "failed" });
    const status = statusOf("pong-1");
    expect(status.reason).toBe("сессия убита сигналом SIGKILL");
    expect(status.signal).toBe("SIGKILL");
    expect(status.exitCode).toBe(-1);
    await Promise.resolve();
    expect(notified[0]).toContain(": failed — сессия убита сигналом SIGKILL");
  });

  it("убита SIGTERM без тайм-аута — тоже failed", async () => {
    place("pong-1", header());
    outcome = { ...outcome, exitCode: -1, signal: "SIGTERM" };
    expect(await new TaskChannel(deps).tick()).toMatchObject({ state: "failed" });
    expect(statusOf("pong-1").reason).toBe("сессия убита сигналом SIGTERM");
  });

  it("кода выхода нет и сигнала нет — failed, а не done", async () => {
    place("pong-1", header());
    outcome = { ...outcome, exitCode: -1, signal: null };
    expect(await new TaskChannel(deps).tick()).toMatchObject({ state: "failed" });
    expect(statusOf("pong-1").reason).toContain("кода выхода нет");
  });

  it("тайм-аут со SIGTERM остаётся timeout: свой срок называется первым", async () => {
    place("pong-1", header({ "timeout-min": "5" }));
    outcome = { ...outcome, timedOut: true, exitCode: -1, signal: "SIGTERM" };
    expect(await new TaskChannel(deps).tick()).toMatchObject({ state: "timeout" });
  });

  // Ред. 9: owner-yes спорит сам с собой — отказ до запуска, без памяти повторов.
  it("owner-yes с противоречием — refused до запуска, исправленный файл проходит", async () => {
    place("pong-1", header({ "owner-yes": "выкладка; без выкладки" }));
    const channel = new TaskChannel(deps);
    expect(await channel.tick()).toMatchObject({ state: "refused" });
    expect(sessionArgs).toHaveLength(0);
    expect(statusOf("pong-1").reason).toContain("противоречит себе");
    await Promise.resolve();
    expect(notified[0]).toContain("refused — owner-yes противоречит себе");

    place("pong-1", header({ "owner-yes": "—" }));
    expect(await channel.tick()).toMatchObject({ state: "done" });
    expect(sessionArgs).toHaveLength(1);
  });

  it("сессия упала исключением — failed, и замок отпущен", async () => {
    place("pong-1", header());
    deps.runSession = async () => {
      throw new Error("claude не запустился");
    };
    expect(await new TaskChannel(deps).tick()).toMatchObject({ state: "failed" });
    expect(lockedBy).toBeNull();
  });

  it("канал выключен — задание отклонено, а не отложено", async () => {
    place("pong-1", header());
    deps.isEnabled = () => false;
    expect(await new TaskChannel(deps).tick()).toMatchObject({
      state: "refused",
      reason: "канал выключен",
    });
    expect(sessionArgs).toHaveLength(0);
  });

  it("нет подписи — refused, и отчёт о причине есть", async () => {
    writeFileSync(taskPaths(tasks, "pong-1").task, header());
    writeFileSync(taskPaths(tasks, "pong-1").sig, "это не подпись");
    const result = await new TaskChannel(deps).tick();
    expect(result?.state).toBe("refused");
    expect(statusOf("pong-1").reason).toBeTruthy();
    expect(existsSync(outboxPaths(root, "pong-1").report)).toBe(false);
  });
});

describe("процессы pwtask", () => {
  it("уцелевший процесс после сессии — needs-manual", async () => {
    place("pong-1", header());
    leftover = ["123456"];
    const result = await new TaskChannel(deps).tick();
    expect(result).toMatchObject({ state: "needs-manual" });
    expect(statusOf("pong-1").reason).toContain("123456");
  });

  it("проверить не удалось — тоже needs-manual, а не «наверное пусто»", async () => {
    place("pong-1", header());
    deps.pwtaskProcessesLeft = async () => {
      throw new Error("pgrep не отвечает");
    };
    expect(await new TaskChannel(deps).tick()).toMatchObject({ state: "needs-manual" });
  });

  it("уборка зовётся при любом исходе, в том числе при падении сессии", async () => {
    place("pong-1", header());
    const kill = vi.fn(async () => {});
    deps.killPwtask = kill;
    deps.runSession = async () => {
      throw new Error("упало");
    };
    await new TaskChannel(deps).tick();
    expect(kill).toHaveBeenCalledTimes(1);
  });
});

describe("Telegram недоступен", () => {
  it("задание идёт до конца и без уведомлений", async () => {
    place("pong-1", header());
    deps.notify = async () => {
      throw new Error("chat not found");
    };
    expect(await new TaskChannel(deps).tick()).toEqual({ id: "pong-1", state: "done" });
    expect(statusOf("pong-1").state).toBe("done");
    expect(logged.some((l) => l.includes("уведомление не ушло"))).toBe(true);
  });
});

describe("повтор", () => {
  it("решённое задание второй раз не разбирается: очередь пуста, обход молчит", async () => {
    place("pong-1", header());
    const channel = new TaskChannel(deps);
    expect(await channel.tick()).toMatchObject({ state: "done" });
    const before = notified.length;
    expect(await channel.tick()).toBeNull();
    expect(await channel.tick()).toBeNull();
    expect(notified).toHaveLength(before);
  });

  it("тот же файл, положенный снова, отклонён как повтор — без outbox и без Telegram, и вынесен", async () => {
    place("pong-1", header());
    const channel = new TaskChannel(deps);
    await channel.tick();
    await Promise.resolve();
    const before = notified.length;

    place("pong-1", header());
    const again = new TaskChannel({ ...deps, outbox: new TaskOutbox(root) });
    expect(await again.tick()).toMatchObject({ state: "refused" });
    expect(sessionArgs).toHaveLength(1);
    expect(notified).toHaveLength(before);
    expect(statusOf("pong-1").state).toBe("done");
    expect(readdirSync(tasks)).toEqual([]);
    expect(await again.tick()).toBeNull();
  });
});

describe("имена и id не по правилу", () => {
  it("файл с именем не по правилу id: один отказ за всё время, никуда не переносится", async () => {
    writeFileSync(join(tasks, "-x.task.md"), header({ id: "-x" }));
    writeFileSync(join(tasks, "-x.task.md.sig"), "подпись");
    const channel = new TaskChannel(deps);
    expect(await channel.tick()).toBeNull();
    expect(await channel.tick()).toBeNull();
    // Память переживает перезапуск: новый наблюдатель тоже молчит.
    expect(await new TaskChannel(deps).tick()).toBeNull();
    expect(notified).toHaveLength(1);
    expect(notified[0]).toContain("имя файла задания не по правилу id");
    expect(readdirSync(tasks).sort()).toEqual(["-x.task.md", "-x.task.md.sig"]);
    expect(existsSync(join(root, "inbox", "tasks-done"))).toBe(false);
  });

  it("id «../x» в шапке: отказ, через id шапки ничего не переносится, пара — по имени файла", async () => {
    place("pong-1", header({ id: "../x" }));
    expect(await new TaskChannel(deps).tick()).toMatchObject({ state: "refused" });
    expect(sessionArgs).toHaveLength(0);
    expect(readdirSync(join(root, "inbox", "tasks-done"))).toEqual(["pong-1"]);
    expect(existsSync(join(root, "inbox", "x"))).toBe(false);
    expect(existsSync(join(root, "x"))).toBe(false);
  });
});

describe("после сессии — сборка и выкладка", () => {
  it("отказ сборки или выкладки превращает done в needs-manual", async () => {
    place("pong-1", header());
    deps.finishTask = async () => ({
      state: "needs-manual",
      reason: "в .next нашлась заглушка build-stub",
    });
    const result = await new TaskChannel(deps).tick();
    expect(result).toMatchObject({ state: "needs-manual" });
    expect(statusOf("pong-1").reason).toContain("build-stub");
  });

  it("удачная сборка оставляет done и получает шапку с правами", async () => {
    place("pong-1", header({ "owner-yes": "выкладка", deploy: "push+restart poolwatt-web" }));
    const seenArgs: unknown[] = [];
    deps.finishTask = async (args) => {
      seenArgs.push(args);
      return { state: "done" };
    };
    expect(await new TaskChannel(deps).tick()).toMatchObject({ state: "done" });
    expect(seenArgs).toHaveLength(1);
    expect(seenArgs[0]).toMatchObject({
      grants: expect.objectContaining({ deploy: true }),
      sessionText: "pong",
    });
  });

  it("исключение в сборке — needs-manual, а не падение канала", async () => {
    place("pong-1", header());
    deps.finishTask = async () => {
      throw new Error("bundle не передался");
    };
    const result = await new TaskChannel(deps).tick();
    expect(result).toMatchObject({ state: "needs-manual" });
    expect(statusOf("pong-1").reason).toContain("bundle не передался");
  });

  // Ред. 8б: сборка и format-patch — процессы pwtask после сессии; уборка и после них.
  it("процесс pwtask, переживший сборку, — needs-manual; уборка идёт и после сборки", async () => {
    place("pong-1", header());
    let kills = 0;
    deps.killPwtask = async () => {
      kills++;
    };
    deps.finishTask = async () => {
      leftover = ["4242 gpg"];
      return { state: "done" };
    };
    const result = await new TaskChannel(deps).tick();
    expect(result).toMatchObject({ state: "needs-manual" });
    expect(statusOf("pong-1").reason).toContain("после сборки остались процессы pwtask: 4242 gpg");
    expect(kills).toBe(2);
  });

  it("после неудачной сессии сборки нет вовсе", async () => {
    place("pong-1", header());
    outcome = { ...outcome, exitCode: 3 };
    let called = false;
    deps.finishTask = async () => {
      called = true;
      return { state: "done" };
    };
    expect(await new TaskChannel(deps).tick()).toMatchObject({ state: "failed" });
    expect(called).toBe(false);
  });
});

describe("ред. 8: исход по закрытию процесса", () => {
  const base = {
    finalText: "отчёт",
    stderr: "",
    claudeSessionId: null,
    timedOut: false,
    cancelled: false,
    commits: [],
  };

  it("код null и SIGKILL — кода нет (-1) и сигнал назван, а не ноль", () => {
    expect(sessionOutcomeFromClose({ ...base, code: null, signal: "SIGKILL" })).toMatchObject({
      exitCode: -1,
      signal: "SIGKILL",
    });
  });

  it("код 0 без сигнала — ноль", () => {
    expect(sessionOutcomeFromClose({ ...base, code: 0, signal: null })).toMatchObject({ exitCode: 0, signal: null });
  });

  it("пустой текст сессии — хвост stderr", () => {
    const out = sessionOutcomeFromClose({ ...base, finalText: "", stderr: "x".repeat(2000) + "конец", code: 1, signal: null });
    expect(out.finalText.endsWith("конец")).toBe(true);
    expect(out.finalText.length).toBe(1500);
  });

  it("отмена при тайм-ауте не считается отменой", () => {
    expect(sessionOutcomeFromClose({ ...base, code: null, signal: "SIGTERM", timedOut: true, cancelled: true }).cancelled).toBe(false);
  });
});

describe("ред. 8: развёрнутый итог в Telegram", () => {
  it("коммиты сессии и текст отчёта — в одном сообщении", async () => {
    place("pong-1", header());
    outcome = {
      ...outcome,
      commits: ["abc1234 feat: журнал входов"],
      finalText: "Сделано: раздел 1.\nНе сделано: раздел 4 — нет прав.",
    };
    await new TaskChannel(deps).tick();
    await Promise.resolve();
    expect(notified).toHaveLength(1);
    expect(notifiedFull[0]).toContain("Коммиты в клоне pwtask (1):\n• abc1234 feat: журнал входов");
    expect(notifiedFull[0]).toContain("Не сделано: раздел 4 — нет прав.");
    // Шапка, которая уходит и в группы, — без отчёта и без коммитов.
    expect(notified[0]).toBe("Задание Trientes pong-1 («Скажи «pong» и закончи.»): done");
  });

  it("секрет из отчёта в чат не идёт, а полный отчёт остаётся в outbox", async () => {
    place("pong-1", header());
    outcome = { ...outcome, finalText: "строка NEXTAUTH_SECRET=zzz-секрет" };
    await new TaskChannel(deps).tick();
    await Promise.resolve();
    expect(notifiedFull[0]).toContain("NEXTAUTH_SECRET=<скрыто>");
    expect(notifiedFull[0]).not.toContain("zzz-секрет");
    expect(notified[0]).not.toContain("zzz-секрет");
    expect(readFileSync(outboxPaths(root, "pong-1").report, "utf8")).toContain("zzz-секрет");
  });
});
