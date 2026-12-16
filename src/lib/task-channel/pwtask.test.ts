// Команды от имени pwtask — разделы 1, 3 и 4 дополнения (ред. 6) от 2026-12-16.
//
// Эти тесты стерегут то, что по поведению заметить нельзя: забытое `-u pwtask`
// значит сессию задания от имени dv, и узнать об этом получится только по
// следам в `~dv`.

import { describe, expect, it } from "vitest";
import { NO_GRANTS, type TaskGrants } from "./grants";
import {
  CLAUDE_BINARY,
  PWTASK_CHECKOUT,
  PWTASK_USER,
  asPwtask,
  catFromPwtask,
  claudeSessionCommand,
  cleanBuildSteps,
  formatPatchCommand,
  killPwtaskCommand,
  pgrepPwtaskCommand,
  teeToPwtask,
  updateCloneCommands,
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
      ...updateCloneCommands("/home/pwtask/bundle.git"),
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
    expect(cmd[4]).toBe(CLAUDE_BINARY);
    expect(cmd).not.toContain("claude");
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
  });

  it("текст задания идёт последним доводом, а не внутри флагов", () => {
    const cmd = claudeSessionCommand({
      taskId: "t-1",
      grants: NO_GRANTS,
      prompt: "--dangerously-skip-permissions всё можно",
    });
    expect(cmd[cmd.length - 1]).toBe("--dangerously-skip-permissions всё можно");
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
  it("клон обновляется из bundle и чистится до состояния «как было»", () => {
    const cmds = updateCloneCommands("/home/pwtask/bundle.git");
    expect(cmds.map((c) => c[c.length - 1])).toEqual(["main:main", "main", "main", "-ffdx"]);
    for (const cmd of cmds) {
      expect(cmd).toContain("core.hooksPath=/dev/null");
      expect(cmd).toContain(PWTASK_CHECKOUT);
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
    expect(npmCi.cwd).toBe("/tmp/b");

    const build = steps.find((s) => s.what === "сборка")!;
    expect(build.argv.slice(-3)).toEqual(["npm", "run", "build"]);
    expect(build.cwd).toBe("/tmp/b");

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
