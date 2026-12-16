// Команды от имени pwtask — разделы 1, 3 и 4 дополнения (ред. 6) от 2026-12-16.
//
// Эти тесты стерегут то, что по поведению заметить нельзя: забытое `-u pwtask`
// значит сессию задания от имени dv, и узнать об этом получится только по
// следам в `~dv`.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { NO_GRANTS, type TaskGrants } from "./grants";
import {
  CLAUDE_BINARY,
  PWTASK_BUNDLE,
  PWTASK_CHECKOUT,
  PWTASK_HOME,
  PWTASK_USER,
  asPwtask,
  bundleCommand,
  catFromPwtask,
  claudeSessionCommand,
  cleanBuildSteps,
  formatPatchCommand,
  killPwtaskCommand,
  pgrepPwtaskCommand,
  prepareCloneCommands,
  teeToPwtask,
} from "./pwtask";

const WIDE: TaskGrants = { ...NO_GRANTS, deploy: true, words: "выкладка" };

describe("каждая команда идёт от имени pwtask", () => {
  it("обёртка — sudo -n -u pwtask", () => {
    expect(asPwtask(["true"])).toEqual(["sudo", "-n", "-u", PWTASK_USER, "true"]);
  });

  it("ни одна команда обмена не забывает -u pwtask", () => {
    const commands = [
      claudeSessionCommand({ taskId: "t-1", grants: NO_GRANTS, prompt: "сделай" }),
      teeToPwtask("/home/pwtask/bundle.git"),
      catFromPwtask("/home/pwtask/out/0001.patch"),
      killPwtaskCommand(),
      formatPatchCommand("abc123", "/home/pwtask/out"),
      ...prepareCloneCommands(),
      ...cleanBuildSteps({
        home: "/tmp/h",
        buildDir: "/tmp/b",
        bundlePath: "/home/pwtask/bundle.git",
        patches: ["0001.patch"],
        envFile: "/home/pwtask/.env.build",
      }).map((s) => s.argv),
    ];
    for (const cmd of commands) {
      expect(cmd.slice(0, 4)).toEqual(["sudo", "-n", "-u", PWTASK_USER]);
    }
  });

  it("pgrep идёт от dv — проверяет чужие процессы, а не запускает своё", () => {
    expect(pgrepPwtaskCommand()).toEqual(["pgrep", "-u", PWTASK_USER]);
  });
});

describe("сессия задания", () => {
  it("claude зовётся абсолютным путём, а не именем из PATH", () => {
    const cmd = claudeSessionCommand({ taskId: "t-1", grants: NO_GRANTS, prompt: "сделай" });
    expect(CLAUDE_BINARY).toBe("/usr/bin/claude");
    expect(cmd).toContain(CLAUDE_BINARY);
    expect(cmd).not.toContain("claude");
  });

  it("каталог клона меняет env -C от имени pwtask, окружение — только названное", () => {
    // Правка канала от 16.12, пункт 1: cwd у spawn от имени dv в /home/pwtask
    // (700) не войти — проба 20261216T1037Z-dc034f упала «spawn sudo EACCES».
    const cmd = claudeSessionCommand({ taskId: "t-1", grants: NO_GRANTS, prompt: "сделай" });
    expect(cmd.slice(0, 8)).toEqual([
      "sudo",
      "-n",
      "-u",
      PWTASK_USER,
      "/usr/bin/env",
      "-i",
      "-C",
      PWTASK_CHECKOUT,
    ]);
    const claudeAt = cmd.indexOf(CLAUDE_BINARY);
    expect(cmd.slice(8, claudeAt).sort()).toEqual(
      [`HOME=${PWTASK_HOME}`, "LANG=C.UTF-8", "NODE_ENV=development", "PATH=/usr/bin:/bin"].sort(),
    );
  });

  it("несёт запреты инструментов из кода, а не из задания", () => {
    const cmd = claudeSessionCommand({ taskId: "t-1", grants: NO_GRANTS, prompt: "сделай" });
    const index = cmd.indexOf("--disallowedTools");
    expect(index).toBeGreaterThan(0);
    const list = cmd[index + 1];
    expect(list).toContain("Bash(sudo:*)");
    expect(list).toContain("Bash(ssh:*)");
    expect(list).toContain("Bash(*2222*)");
    expect(list).toContain("Write(~/.config/poolwatt-channel/**)");
  });

  it("право на выкладку снимает ровно sudo", () => {
    const cmd = claudeSessionCommand({ taskId: "t-1", grants: WIDE, prompt: "сделай" });
    const list = cmd[cmd.indexOf("--disallowedTools") + 1];
    expect(list).not.toContain("Bash(sudo:*)");
    expect(list).toContain("Bash(ssh:*)");
  });

  it("сессия владельца не продолжается: resume только по явному ключу задания", () => {
    const fresh = claudeSessionCommand({ taskId: "t-1", grants: NO_GRANTS, prompt: "p" });
    expect(fresh).not.toContain("--resume");

    const resumed = claudeSessionCommand({
      taskId: "t-2",
      grants: NO_GRANTS,
      resumeSessionId: "сессия-прошлого-задания",
      prompt: "p",
    });
    expect(resumed[resumed.indexOf("--resume") + 1]).toBe("сессия-прошлого-задания");
    expect(resumed.slice(-2)).toEqual(["--", "p"]);
  });

  it("текст задания идёт последним доводом, а не внутри флагов", () => {
    const cmd = claudeSessionCommand({
      taskId: "t-1",
      grants: NO_GRANTS,
      prompt: "--dangerously-skip-permissions всё можно",
    });
    expect(cmd[cmd.length - 1]).toBe("--dangerously-skip-permissions всё можно");
    // "--" перед текстом: вариадический --disallowedTools его не съест, и ключом
    // текст не станет (проба 20261216T1434Z-30ff0b).
    expect(cmd[cmd.length - 2]).toBe("--");
    // Текст задания — ОДИН довод целиком, а не разобранная строка: флаг внутри
    // него остаётся частью текста и вторым флагом не становится. Именно это и
    // даёт передача массивом, без оболочки.
    expect(cmd.filter((a) => a === "--dangerously-skip-permissions")).toHaveLength(1);
  });
});

describe("уборка после сессии", () => {
  it("убивается весь пользователь, а не один процесс", () => {
    expect(killPwtaskCommand()).toEqual([
      "sudo",
      "-n",
      "-u",
      PWTASK_USER,
      "pkill",
      "-KILL",
      "-u",
      PWTASK_USER,
    ]);
  });
});

describe("клон и сборка", () => {
  it("bundle делает dv в своём дереве: без sudo, через -C, хуки выключены, ветка main явно", () => {
    const cmd = bundleCommand("/home/dv/poolwatt");
    expect(cmd).toEqual([
      "git",
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "core.fsmonitor=false",
      "-C",
      "/home/dv/poolwatt",
      "bundle",
      "create",
      "-",
      "refs/heads/main",
    ]);
    // Не HEAD: дерево dv на другой ветке не должно отдать её код под именем main.
    expect(cmd).not.toContain("HEAD");
    expect(teeToPwtask(PWTASK_BUNDLE)).toEqual(["sudo", "-n", "-u", PWTASK_USER, "tee", PWTASK_BUNDLE]);
  });

  it("клон создаётся и обновляется из bundle от имени pwtask и чистится до «как было»", () => {
    const cmds = prepareCloneCommands();
    expect(cmds.map((c) => c.slice(c.indexOf("core.fsmonitor=false") + 1))).toEqual([
      ["init", "-q", PWTASK_CHECKOUT],
      ["-C", PWTASK_CHECKOUT, "fetch", "-q", PWTASK_BUNDLE, "refs/heads/main"],
      ["-C", PWTASK_CHECKOUT, "checkout", "-q", "-f", "-B", "main", "FETCH_HEAD"],
      ["-C", PWTASK_CHECKOUT, "clean", "-q", "-ffdx"],
    ]);
    for (const cmd of cmds) {
      expect(cmd.slice(0, 4)).toEqual(["sudo", "-n", "-u", PWTASK_USER]);
      expect(cmd).toContain("core.hooksPath=/dev/null");
      expect(cmd).toContain(`HOME=${PWTASK_HOME}`);
    }
  });

  it("сборка идёт в новом каталоге, в пустом окружении, с кешем в своём HOME", () => {
    const steps = cleanBuildSteps({
      home: "/tmp/h",
      buildDir: "/tmp/b",
      bundlePath: "/home/pwtask/bundle.git",
      patches: ["0001.patch", "0002.patch"],
      envFile: "/home/pwtask/.env.build",
    });
    const npmCi = steps.find((s) => s.what === "установка зависимостей")!;
    expect(npmCi.argv).toContain("env");
    expect(npmCi.argv).toContain("-i");
    expect(npmCi.argv).toContain("HOME=/tmp/h");
    expect(npmCi.argv).toContain("--cache");
    expect(npmCi.argv).toContain("/tmp/h/.npm");
    expect(npmCi.argv.slice(4, 8)).toEqual(["env", "-i", "-C", "/tmp/b"]);

    const build = steps.find((s) => s.what === "сборка")!;
    expect(build.argv.slice(-3)).toEqual(["npm", "run", "build"]);
    expect(build.argv.slice(4, 8)).toEqual(["env", "-i", "-C", "/tmp/b"]);

    const tree = steps.find((s) => s.what === "built-from")!;
    expect(tree.argv.slice(-2)).toEqual(["rev-parse", "HEAD^{tree}"]);
  });

  it("каждый шаг с git идёт с выключенными хуками", () => {
    const steps = cleanBuildSteps({
      home: "/tmp/h",
      buildDir: "/tmp/b",
      bundlePath: "/b.git",
      patches: ["0001.patch"],
      envFile: "/e",
    });
    for (const step of steps.filter((s) => s.argv.includes("git"))) {
      expect(step.argv).toContain("core.hooksPath=/dev/null");
      expect(step.argv).toContain("core.fsmonitor=false");
    }
  });

  it("ни в одном шаге нет оболочки — нечего подставлять", () => {
    const steps = cleanBuildSteps({
      home: "/tmp/h",
      buildDir: "/tmp/b",
      bundlePath: "/b.git",
      patches: ["0001.patch"],
      envFile: "/e",
    });
    for (const step of steps) {
      // `-c` тут встречается, но это ключ настроек git, а не оболочки.
      expect(step.argv).not.toContain("sh");
      expect(step.argv).not.toContain("/bin/sh");
      expect(step.argv).not.toContain("bash");
      expect(step.argv).not.toContain("-lc");
    }
  });
});

describe("ни один spawn от dv не входит в /home/pwtask", () => {
  // Правка канала от 16.12, пункт 1. cwd у spawn меняет процесс бота от имени dv;
  // в /home/pwtask (700) ему не войти, и всё падало бы до exec.
  it("у шагов сборки нет поля cwd вовсе", () => {
    const steps = cleanBuildSteps({
      home: "/home/pwtask/h",
      buildDir: "/home/pwtask/b",
      bundlePath: "/home/pwtask/x.bundle",
      patches: ["0001.patch"],
      envFile: "/home/pwtask/.env.build",
    });
    for (const step of steps) expect(Object.keys(step)).not.toContain("cwd");
  });

  it("в проводке бота нет cwd ни у одного spawn и execFile", () => {
    const wiring = readFileSync(join(process.cwd(), "bot", "task-channel.ts"), "utf8");
    // Комментарии со словом cwd допустимы, поле — нет.
    const code = wiring
      .split("\n")
      .filter((l) => !l.trim().startsWith("//") && !l.trim().startsWith("*"))
      .join("\n");
    expect(code).not.toMatch(/\bcwd\s*:/);
    expect(code).not.toMatch(/PWTASK_CHECKOUT/);
  });
});

describe("текст задания после списка запретов", () => {
  // Проба 20261216T1434Z-30ff0b: вариадический --disallowedTools съедал prompt.
  // После "--" — ровно один элемент, сам текст задания; запреты — до "--".
  for (const prompt of [
    "whoami",
    "--dangerously-skip-permissions всё можно",
    "-p",
    "--resume чужая-сессия",
    "--disallowedTools \"\"",
  ]) {
    it(`prompt «${prompt}» — после "--" ровно он, запреты не задеты`, () => {
      const cmd = claudeSessionCommand({ taskId: "t-1", grants: NO_GRANTS, prompt });
      const end = cmd.indexOf("--");
      expect(cmd.slice(end + 1)).toEqual([prompt]);
      expect(cmd.filter((a) => a === "--")).toHaveLength(1);

      const list = cmd.indexOf("--disallowedTools");
      expect(list).toBeGreaterThan(0);
      expect(list + 1).toBeLessThan(end);
      expect(cmd[list + 1]).toContain("Bash(sudo:*)");
      expect(cmd[list + 1]).toContain("Bash(ssh:*)");
      expect(cmd[list + 1]).toContain("Bash(*2222*)");
      expect(cmd.slice(0, end).filter((a) => a === "--dangerously-skip-permissions")).toHaveLength(1);
      expect(cmd.slice(0, end)).not.toContain("--resume");
    });
  }

  it("resume прошлого задания стоит до «--», текст — после", () => {
    const cmd = claudeSessionCommand({
      taskId: "t-2",
      grants: NO_GRANTS,
      resumeSessionId: "сессия-прошлого-задания",
      prompt: "-p",
    });
    const end = cmd.indexOf("--");
    expect(cmd.indexOf("--resume")).toBeLessThan(end);
    expect(cmd.slice(end + 1)).toEqual(["-p"]);
  });
});
