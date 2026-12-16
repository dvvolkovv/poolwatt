// Приём задания — каждый отказ раздела 2 дополнения (ред. 6) от 2026-12-16.
//
// Тесты идут на настоящих ключах и настоящих файлах: отказ, проверенный на
// выдуманной подписи, ничего не говорит о том, что будет с настоящей.

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { acceptTask, pairIsComplete, taskPaths } from "./intake";
import { SeenJournal } from "./seen";

const NAMESPACE = "poolwatt-task";
const NOW = new Date("2026-12-16T10:00:00.000Z");

let root: string;
let tasks: string;
let allowedSigners: string;
let trientesKey: string;
let strangerKey: string;
let seen: SeenJournal;

function makeKey(name: string): { path: string; pub: string } {
  const path = join(root, name);
  execFileSync("ssh-keygen", ["-q", "-t", "ed25519", "-N", "", "-C", name, "-f", path]);
  return { path, pub: readFileSync(`${path}.pub`, "utf8").trim() };
}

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
  const merged = { ...base, ...over };
  return (
    Object.entries(merged)
      .map(([k, v]) => `${k}: ${v}`)
      .join("\n") + "\n\nСкажи «pong» и закончи.\n"
  );
}

/** Положить пару файлов и подписать её названным ключом. */
function place(fileId: string, body: string, key = trientesKey, namespace = NAMESPACE): void {
  const { task, sig } = taskPaths(tasks, fileId);
  writeFileSync(task, body);
  const copy = `${task}.tosign`;
  writeFileSync(copy, body);
  execFileSync("ssh-keygen", ["-Y", "sign", "-f", key, "-n", namespace, copy], {
    stdio: "ignore",
  });
  writeFileSync(sig, readFileSync(`${copy}.sig`));
  rmSync(copy);
  rmSync(`${copy}.sig`);
}

function accept(fileId = "pong-1", over: Partial<Parameters<typeof acceptTask>[0]> = {}) {
  return acceptTask({
    dir: tasks,
    fileId,
    allowedSigners,
    principal: "trientes",
    namespace: NAMESPACE,
    seen,
    now: NOW,
    enabled: true,
    ...over,
  });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pwt-intake-"));
  tasks = join(root, "inbox", "tasks");
  mkdirSync(tasks, { recursive: true });
  const trientes = makeKey("trientes");
  strangerKey = makeKey("stranger").path;
  trientesKey = trientes.path;
  allowedSigners = join(root, "allowed_signers");
  writeFileSync(
    allowedSigners,
    `trientes namespaces="${NAMESPACE}" ${trientes.pub.split(" ").slice(0, 2).join(" ")} ${NAMESPACE}\n`,
  );
  seen = new SeenJournal(SeenJournal.pathFor(root));
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("задание принимается", () => {
  it("полная пара с верной подписью и хорошей шапкой", () => {
    place("pong-1", header());
    const result = accept();
    expect(result.state).toBe("accepted");
    expect(result.state === "accepted" && result.header.id).toBe("pong-1");
    expect(result.state === "accepted" && result.body.trim()).toBe("Скажи «pong» и закончи.");
  });

  it("неполная пара наблюдателем не берётся вовсе", () => {
    writeFileSync(taskPaths(tasks, "half").task, header({ id: "half" }));
    expect(pairIsComplete(tasks, "half")).toBe(false);
    place("pong-1", header());
    expect(pairIsComplete(tasks, "pong-1")).toBe(true);
  });
});

describe("отказы", () => {
  it("нет .sig", () => {
    writeFileSync(taskPaths(tasks, "pong-1").task, header());
    expect(accept()).toMatchObject({ state: "refused", reason: expect.stringContaining("подписи нет") });
  });

  it("подпись не сходится — правка после подписи", () => {
    place("pong-1", header());
    const { task } = taskPaths(tasks, "pong-1");
    writeFileSync(task, header({ "timeout-min": "240" }));
    expect(accept().state).toBe("refused");
  });

  it("не тот принципал — чужой ключ", () => {
    place("pong-1", header(), strangerKey);
    expect(accept().state).toBe("refused");
  });

  it("не то пространство имён", () => {
    place("pong-1", header(), trientesKey, "что-то-другое");
    expect(accept().state).toBe("refused");
  });

  it("id не того вида", () => {
    place("плохой id", header({ id: "плохой id" }));
    expect(accept("плохой id").state).toBe("refused");
  });

  it("id не равен имени файла", () => {
    place("pong-2", header({ id: "pong-1" }));
    expect(accept("pong-2")).toMatchObject({
      state: "refused",
      reason: expect.stringContaining("id не равен имени файла"),
    });
  });

  it("файл больше 64 КБ", () => {
    place("pong-1", header() + "x".repeat(65 * 1024));
    expect(accept()).toMatchObject({ state: "refused", reason: "файл больше 64 КБ" });
  });

  it("expires прошёл", () => {
    place("pong-1", header({ issued: "2026-12-14T09:00:00Z", expires: "2026-12-14T21:00:00Z" }));
    expect(accept().state).toBe("refused");
  });

  it("issued из будущего больше чем на пять минут", () => {
    place("pong-1", header({ issued: "2026-12-16T10:30:00Z" }));
    expect(accept().state).toBe("refused");
  });

  it("срок больше 24 ч", () => {
    place("pong-1", header({ issued: "2026-12-16T09:00:00Z", expires: "2026-12-17T10:00:00Z" }));
    expect(accept().state).toBe("refused");
  });

  it("повтор id", () => {
    place("pong-1", header());
    const first = accept();
    expect(first.state).toBe("accepted");
    seen.remember({ id: "pong-1", nonce: "ffffffffffffffffffffffffffffffff", at: NOW.toISOString(), from: "trientes", state: "done" });
    expect(accept()).toMatchObject({
      state: "refused",
      reason: expect.stringContaining("id уже было"),
    });
  });

  it("повтор nonce под новым именем", () => {
    seen.remember({
      id: "другое",
      nonce: "0123456789abcdef0123456789abcdef",
      at: NOW.toISOString(),
      from: "trientes",
      state: "done",
    });
    place("pong-1", header());
    expect(accept()).toMatchObject({ state: "refused", reason: "nonce уже был" });
  });

  it("повтор ключа в шапке", () => {
    place("pong-1", `poolwatt-task: 1\nid: pong-1\nid: pong-1\n\nтекст\n`);
    expect(accept()).toMatchObject({
      state: "refused",
      reason: expect.stringContaining("ключ повторён"),
    });
  });

  it("канал выключен", () => {
    place("pong-1", header());
    expect(accept("pong-1", { enabled: false })).toMatchObject({
      state: "refused",
      reason: "канал выключен",
    });
  });
});

describe("байты одни", () => {
  it("подмена файла между проверкой и разбором ничего не меняет", () => {
    place("pong-1", header());
    const result = accept();
    expect(result.state).toBe("accepted");
    if (result.state !== "accepted") return;

    // Файл на диске подменён — но в работу пошли байты, по которым сошлась
    // подпись, и шапка разобрана из них же.
    writeFileSync(taskPaths(tasks, "pong-1").task, header({ "owner-yes": "выкладка" }));
    expect(result.header.ownerYes).toBeNull();
    expect(result.bytes.toString("utf8")).toBe(header());
  });
});

describe("журнал повторов переживает перезапуск", () => {
  it("второй журнал по тому же пути помнит записи первого", () => {
    const path = SeenJournal.pathFor(root);
    seen.remember({ id: "a", nonce: "a".repeat(32), at: NOW.toISOString(), from: "trientes", state: "done" });
    const again = new SeenJournal(path);
    expect(again.seenAs("a", "b".repeat(32))).toBe("id");
    expect(again.seenAs("b", "a".repeat(32))).toBe("nonce");
    expect(again.seenAs("b", "b".repeat(32))).toBeNull();
  });

  it("битая строка не теряет весь журнал", () => {
    const path = SeenJournal.pathFor(root);
    seen.remember({ id: "a", nonce: "a".repeat(32), at: NOW.toISOString(), from: "trientes", state: "done" });
    writeFileSync(path, `{ не json\n${readFileSync(path, "utf8")}`);
    expect(new SeenJournal(path).seenAs("a", "b".repeat(32))).toBe("id");
  });
});
