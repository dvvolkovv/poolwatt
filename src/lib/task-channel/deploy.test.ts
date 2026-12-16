// Выкладка задания — раздел 6 дополнения (ред. 6) от 2026-12-16.
//
// Проверяется не «выложилось», а «не выложилось и ничего не тронуло». Каждый
// путь needs-manual раздела 6 — отдельным случаем, и у каждого ещё одна
// проверка: что у dv после отказа не выполнилось ни одной меняющей команды.

import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, linkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseTaskHeader, type TaskHeader } from "./header";
import { grantsOf } from "./grants";
import { deployTask, type DeployDeps, type DeployInput, type RunResult } from "./deploy";

const NOW = new Date("2026-12-16T10:00:00.000Z");
const TREE = "a".repeat(40);

let root: string;
let staging: string | null;
let ran: string[][];
let notified: string[];
let logged: string[];
let archiveNames: string[];
let stagingSetup: (dir: string) => void;
let results: Map<string, RunResult>;
let deps: DeployDeps;

function headerOf(over: Record<string, string> = {}): TaskHeader {
  const base: Record<string, string> = {
    "poolwatt-task": "1",
    id: "t-1",
    issued: "2026-12-16T09:55:00Z",
    expires: "2026-12-16T21:55:00Z",
    nonce: "0123456789abcdef0123456789abcdef",
    from: "trientes",
    "timeout-min": "30",
    session: "new",
    "owner-yes": "выкладка",
    deploy: "push+restart poolwatt-web",
  };
  const text =
    Object.entries({ ...base, ...over })
      .map(([k, v]) => `${k}: ${v}`)
      .join("\n") + "\n\nсделай\n";
  const parsed = parseTaskHeader(Buffer.from(text, "utf8"), { fileId: "t-1", now: NOW });
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.header;
}

function input(over: Partial<DeployInput> = {}): DeployInput {
  const header = over.header ?? headerOf();
  return {
    header,
    grants: over.grants ?? grantsOf(header),
    patches: ["/home/dv/patches/0001.patch"],
    changedFiles: ["src/app/[locale]/page.tsx"],
    builtFromTree: TREE,
    diffStat: " 1 file changed, 2 insertions(+)",
    ...over,
  };
}

/** Какие команды меняют что-то у dv. Именно их не должно быть после отказа. */
function mutating(): string[][] {
  return ran.filter((cmd) => {
    const text = cmd.join(" ");
    return (
      text.includes(" am ") ||
      text.includes("push") ||
      text.includes("pm2 restart") ||
      text.includes("mv ") ||
      cmd[0] === "mv" ||
      text.includes("migrate deploy")
    );
  });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pwt-deploy-"));
  staging = null;
  ran = [];
  notified = [];
  logged = [];
  archiveNames = ["./", "./BUILD_ID", "./server/app.js"];
  stagingSetup = (dir) => {
    mkdirSync(join(dir, "server"), { recursive: true });
    writeFileSync(join(dir, "server", "app.js"), "ok");
  };
  results = new Map();

  deps = {
    root,
    run: async (argv) => {
      ran.push(argv);
      const key = [...results.keys()].find((k) => argv.join(" ").includes(k));
      if (key) return results.get(key)!;
      if (argv.includes("rev-parse")) return { stdout: `${TREE}\n`, stderr: "", exitCode: 0 };
      return { stdout: "", stderr: "", exitCode: 0 };
    },
    makeStaging: async () => {
      staging = mkdtempSync(join(root, "staging-"));
      stagingSetup(staging);
      return staging;
    },
    removeStaging: async (dir) => rmSync(dir, { recursive: true, force: true }),
    readNextArchive: async () => Buffer.from("архив"),
    listArchiveNames: async () => archiveNames,
    notify: async (text) => {
      notified.push(text);
    },
    log: (line) => logged.push(line),
    hasMvExchange: async () => true,
  };
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("выкладка проходит", () => {
  it("полный путь: am, сверка дерева, перенос, push, перезапуск", async () => {
    const outcome = await deployTask(deps, input());
    expect(outcome).toMatchObject({ state: "done", restarted: ["poolwatt-web"], migrated: false });

    const text = ran.map((c) => c.join(" "));
    expect(text.some((t) => t.includes(" am "))).toBe(true);
    expect(text.some((t) => t.includes("rev-parse"))).toBe(true);
    expect(text.some((t) => t.includes("mv --exchange"))).toBe(true);
    expect(text.some((t) => t.includes("push"))).toBe(true);
    expect(text).toContain("pm2 restart poolwatt-web");
  });

  it("владельцу уведомили до выкладки, и ответа не ждали", async () => {
    await deployTask(deps, input());
    expect(notified).toHaveLength(1);
    expect(notified[0]).toContain("t-1");
    expect(notified[0]).toContain("1 file changed");
    expect(notified[0]).toContain("src/app/[locale]/page.tsx");
  });

  it("недоступный Telegram выкладку не останавливает", async () => {
    deps.notify = async () => {
      throw new Error("chat not found");
    };
    expect((await deployTask(deps, input())).state).toBe("done");
    expect(logged.some((l) => l.includes("уведомление не ушло"))).toBe(true);
  });

  it("каждая команда git идёт в пустом окружении и с выключенными хуками", async () => {
    await deployTask(deps, input());
    for (const cmd of ran.filter((c) => c.includes("git"))) {
      expect(cmd.slice(0, 2)).toEqual(["env", "-i"]);
      expect(cmd).toContain("core.hooksPath=/dev/null");
      expect(cmd).toContain("core.fsmonitor=false");
    }
  });

  it("без --exchange — два переименования, прежняя сборка сохраняется", async () => {
    deps.hasMvExchange = async () => false;
    await deployTask(deps, input());
    const text = ran.map((c) => c.join(" "));
    expect(text).toContain(`mv ${root}/.next ${root}/.next.old`);
    expect(text).toContain(`mv ${root}/.next.new ${root}/.next`);
  });

  it("ни одна команда переноса не несёт --delete", async () => {
    await deployTask(deps, input());
    for (const cmd of ran) expect(cmd).not.toContain("--delete");
  });
});

describe("права", () => {
  it("без слова «выкладка» — needs-manual и ничего не тронуто", async () => {
    const header = headerOf({ "owner-yes": "—" });
    const outcome = await deployTask(deps, input({ header, grants: grantsOf(header) }));
    expect(outcome.state).toBe("needs-manual");
    expect(outcome.reason).toContain("выкладка");
    expect(mutating()).toEqual([]);
  });

  it("без строки deploy в шапке — needs-manual", async () => {
    const header = headerOf({ deploy: "—" });
    const outcome = await deployTask(deps, input({ header, grants: grantsOf(header) }));
    expect(outcome.state).toBe("needs-manual");
    expect(mutating()).toEqual([]);
  });

  it("poolwatt-bot в шапке — needs-manual, перезапуска нет", async () => {
    const header = headerOf({ deploy: "push+restart poolwatt-bot" });
    const outcome = await deployTask(deps, input({ header, grants: grantsOf(header) }));
    expect(outcome.state).toBe("needs-manual");
    expect(outcome.reason).toContain("poolwatt-bot");
    expect(mutating()).toEqual([]);
  });
});

describe("пути needs-manual раздела 6", () => {
  const always = [
    "bot/index.ts",
    "ecosystem.config.js",
    "scripts/seed.ts",
    ".github/workflows/ci.yml",
    "src/lib/task-channel/header.ts",
    ".npmrc",
    ".yarnrc.yml",
    ".nvmrc",
    ".node-version",
    ".env.local",
  ];

  for (const path of always) {
    it(`${path} — вручную даже с широким owner-yes`, async () => {
      const header = headerOf({
        "owner-yes": "выкладка, зависимости, миграции, вход и роли, боевые секреты",
      });
      const outcome = await deployTask(
        deps,
        input({ header, grants: grantsOf(header), changedFiles: [path] }),
      );
      expect(outcome.state).toBe("needs-manual");
      expect(outcome.reason).toContain(path);
      expect(mutating()).toEqual([]);
    });
  }

  it("package.json без слова «зависимости» — вручную", async () => {
    const outcome = await deployTask(deps, input({ changedFiles: ["package.json"] }));
    expect(outcome.state).toBe("needs-manual");
    expect(mutating()).toEqual([]);
  });

  it("prisma/ без слова «миграции» — вручную", async () => {
    const outcome = await deployTask(deps, input({ changedFiles: ["prisma/schema.prisma"] }));
    expect(outcome.state).toBe("needs-manual");
    expect(mutating()).toEqual([]);
  });

  it("вход и роли без своего слова — вручную", async () => {
    const outcome = await deployTask(deps, input({ changedFiles: ["src/lib/auth.ts"] }));
    expect(outcome.state).toBe("needs-manual");
    expect(mutating()).toEqual([]);
  });

  it("со словом «миграции» миграции накатывает dv, и это видно", async () => {
    const header = headerOf({ "owner-yes": "выкладка и миграции" });
    const outcome = await deployTask(
      deps,
      input({
        header,
        grants: grantsOf(header),
        changedFiles: ["prisma/migrations/20261216_x/migration.sql"],
      }),
    );
    expect(outcome).toMatchObject({ state: "done", migrated: true });
    expect(ran.map((c) => c.join(" "))).toContain("npx prisma migrate deploy");
    expect(logged.some((l) => l.includes("миграции накатил dv"))).toBe(true);
  });
});

describe("сверка дерева", () => {
  it("дерево не сошлось — ничего не выкладывается", async () => {
    results.set("rev-parse", { stdout: `${"b".repeat(40)}\n`, stderr: "", exitCode: 0 });
    const outcome = await deployTask(deps, input());
    expect(outcome.state).toBe("needs-manual");
    expect(outcome.reason).toContain("built-from");

    // `am` уже прошёл — это и есть смысл сверки: дальше него не идём.
    const text = ran.map((c) => c.join(" "));
    expect(text.some((t) => t.includes("push"))).toBe(false);
    expect(text.some((t) => t.includes("pm2 restart"))).toBe(false);
    expect(text.some((t) => t.startsWith("mv"))).toBe(false);
  });

  it("am не прошёл — дальше не идём", async () => {
    results.set(" am ", { stdout: "", stderr: "patch does not apply", exitCode: 128 });
    const outcome = await deployTask(deps, input());
    expect(outcome.state).toBe("needs-manual");
    expect(ran.map((c) => c.join(" ")).some((t) => t.includes("push"))).toBe(false);
  });
});

describe("перенос .next", () => {
  it("символическая ссылка на ~dv/.ssh — needs-manual, staging удалён", async () => {
    stagingSetup = (dir) => symlinkSync("/home/dv/.ssh", join(dir, "keys"));
    const outcome = await deployTask(deps, input());
    expect(outcome.state).toBe("needs-manual");
    expect(outcome.reason).toContain("символическая ссылка");
    expect(ran.map((c) => c.join(" ")).some((t) => t.includes("mv --exchange"))).toBe(false);
  });

  it("жёсткая ссылка — needs-manual", async () => {
    stagingSetup = (dir) => {
      writeFileSync(join(dir, "a.js"), "x");
      linkSync(join(dir, "a.js"), join(dir, "b.js"));
    };
    const outcome = await deployTask(deps, input());
    expect(outcome.state).toBe("needs-manual");
    expect(outcome.reason).toContain("жёсткая ссылка");
  });

  it("путь с «..» в архиве — needs-manual, и распаковки не было вовсе", async () => {
    archiveNames = ["./BUILD_ID", "../../home/dv/.ssh/authorized_keys"];
    const outcome = await deployTask(deps, input());
    expect(outcome.state).toBe("needs-manual");
    expect(outcome.reason).toContain("«..»");
    expect(ran.map((c) => c.join(" ")).some((t) => t.includes("tar"))).toBe(false);
  });

  it("путь от корня в архиве — needs-manual", async () => {
    archiveNames = ["/home/dv/.ssh/authorized_keys"];
    expect((await deployTask(deps, input())).state).toBe("needs-manual");
  });

  it("распаковка идёт без чужого владельца и чужих прав", async () => {
    await deployTask(deps, input());
    const untar = ran.find((c) => c[0] === "/usr/bin/tar")!;
    expect(untar).toContain("--no-same-owner");
    expect(untar).toContain("--no-same-permissions");
  });
});

describe("push и перезапуск", () => {
  it("push не прошёл — процессы не трогаются", async () => {
    results.set("push", { stdout: "", stderr: "rejected", exitCode: 1 });
    const outcome = await deployTask(deps, input());
    expect(outcome.state).toBe("needs-manual");
    expect(ran.map((c) => c.join(" ")).some((t) => t.includes("pm2 restart"))).toBe(false);
  });

  it("перезапуск не прошёл — сказано, что успели перезапустить", async () => {
    const header = headerOf({ deploy: "push+restart poolwatt-web poolwatt-worker" });
    results.set("pm2 restart poolwatt-worker", { stdout: "", stderr: "no such process", exitCode: 1 });
    const outcome = await deployTask(deps, input({ header, grants: grantsOf(header) }));
    expect(outcome).toMatchObject({ state: "needs-manual", restarted: ["poolwatt-web"] });
  });
});
