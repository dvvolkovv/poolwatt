// Сборка и перенос — разделы 4 и 6 дополнения (ред. 6) от 2026-12-16.
//
// Командные строки проверяются целиком, а не «примерно»: отсутствие `env -i`
// или `core.hooksPath=/dev/null` ничем не проявится до того дня, когда хук в
// чужом клоне исполнится нашими руками.

import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BUILD_STUB,
  envBuildFrom,
  envPrefix,
  gitCommand,
  npmBuildCommand,
  npmCiCommand,
  serverVarNames,
  stubGrepCommand,
  treeHashCommand,
} from "./build";
import {
  exchangeCommands,
  inspectStaging,
  inspectTarListing,
  tarFromCommand,
  tarListCommand,
  untarCommand,
} from "./staging";

describe("окружение сборки", () => {
  const home = "/tmp/fresh-home";

  it("env -i и ровно четыре переменные", () => {
    expect(envPrefix(home)).toEqual([
      "env",
      "-i",
      `HOME=${home}`,
      `TMPDIR=${home}`,
      "PATH=/usr/bin:/bin",
      "NEXT_TELEMETRY_DISABLED=1",
    ]);
  });

  it("TMPDIR тот же, что HOME — временное не переживает сборку", () => {
    const prefix = envPrefix(home);
    expect(prefix).toContain(`TMPDIR=${home}`);
    expect(prefix).toContain(`HOME=${home}`);
  });

  it("git идёт с выключенными хуками и слежением", () => {
    const cmd = gitCommand(home, ["am", "0001.patch"]);
    expect(cmd.slice(0, 6)).toEqual(envPrefix(home));
    expect(cmd).toContain("-c");
    expect(cmd).toContain("core.hooksPath=/dev/null");
    expect(cmd).toContain("core.fsmonitor=false");
    expect(cmd.slice(-2)).toEqual(["am", "0001.patch"]);
  });

  it("npm ci кладёт кеш в тот же свежий HOME", () => {
    expect(npmCiCommand(home)).toEqual([...envPrefix(home), "npm", "ci", "--cache", `${home}/.npm`]);
  });

  it("npm run build идёт в том же пустом окружении", () => {
    expect(npmBuildCommand(home)).toEqual([...envPrefix(home), "npm", "run", "build"]);
  });

  it("built-from берётся как дерево HEAD", () => {
    expect(treeHashCommand(home).slice(-2)).toEqual(["rev-parse", "HEAD^{tree}"]);
  });
});

describe(".env.build", () => {
  const envLocal = [
    "# комментарий",
    "",
    "DATABASE_URL=postgresql://poolwatt:настоящийпароль@127.0.0.1:5432/poolwatt",
    "NEXTAUTH_SECRET=оченьдлинныйсекрет",
    "NEXT_PUBLIC_BASE_URL=https://poolwatt.com",
    "TALERID_CLIENT_SECRET=секрет",
    "NEXT_PUBLIC_MAP_STYLE=outdoors",
    "не строка вовсе",
  ].join("\n");

  it("настоящими остаются только NEXT_PUBLIC_*", () => {
    const built = envBuildFrom(envLocal);
    expect(built).toContain("NEXT_PUBLIC_BASE_URL=https://poolwatt.com");
    expect(built).toContain("NEXT_PUBLIC_MAP_STYLE=outdoors");
  });

  it("серверные сохраняют имя и теряют значение", () => {
    const built = envBuildFrom(envLocal);
    expect(built).toContain(`DATABASE_URL=${BUILD_STUB}`);
    expect(built).toContain(`NEXTAUTH_SECRET=${BUILD_STUB}`);
    expect(built).toContain(`TALERID_CLIENT_SECRET=${BUILD_STUB}`);
  });

  it("ни одного настоящего серверного значения в файле нет", () => {
    const built = envBuildFrom(envLocal);
    for (const secret of ["настоящийпароль", "оченьдлинныйсекрет", "секрет"]) {
      expect(built).not.toContain(secret);
    }
  });

  it("имена серверных переменных можно назвать в отчёте без значений", () => {
    expect(serverVarNames(envLocal)).toEqual([
      "DATABASE_URL",
      "NEXTAUTH_SECRET",
      "TALERID_CLIENT_SECRET",
    ]);
  });

  it("поиск заглушки идёт по собранному .next", () => {
    expect(stubGrepCommand("/tmp/build/.next")).toEqual([
      "grep",
      "-rl",
      BUILD_STUB,
      "/tmp/build/.next",
    ]);
  });
});

describe("перенос .next", () => {
  let staging: string;

  beforeEach(() => {
    staging = mkdtempSync(join(tmpdir(), "pwt-staging-"));
  });
  afterEach(() => rmSync(staging, { recursive: true, force: true }));

  it("чистый каталог проходит", () => {
    mkdirSync(join(staging, "server"), { recursive: true });
    writeFileSync(join(staging, "server", "app.js"), "ok");
    writeFileSync(join(staging, "BUILD_ID"), "abc");
    expect(inspectStaging(staging)).toEqual([]);
  });

  it("символическая ссылка на ~dv/.ssh — needs-manual", () => {
    symlinkSync("/home/dv/.ssh", join(staging, "keys"));
    expect(inspectStaging(staging)).toMatchObject([
      { path: "keys", why: "символическая ссылка" },
    ]);
  });

  it("символическая ссылка в глубине тоже видна", () => {
    mkdirSync(join(staging, "static", "chunks"), { recursive: true });
    symlinkSync("/home/dv/poolwatt/.env.local", join(staging, "static", "chunks", "env.js"));
    const found = inspectStaging(staging);
    expect(found).toHaveLength(1);
    expect(found[0].why).toBe("символическая ссылка");
  });

  it("жёсткая ссылка — needs-manual", () => {
    const original = join(staging, "a.js");
    writeFileSync(original, "x");
    linkSync(original, join(staging, "b.js"));
    const found = inspectStaging(staging);
    expect(found).toHaveLength(2);
    for (const f of found) expect(f.why).toContain("жёсткая ссылка");
  });

  it("путь с «..» ловится в списке архива, до распаковки", () => {
    expect(inspectTarListing(["./server/app.js", "../../../home/dv/.ssh/authorized_keys"])).toMatchObject([
      { path: "../../../home/dv/.ssh/authorized_keys", why: expect.stringContaining("«..»") },
    ]);
  });

  it("путь от корня в архиве тоже ловится", () => {
    expect(inspectTarListing(["/home/dv/.ssh/authorized_keys"])).toMatchObject([
      { path: "/home/dv/.ssh/authorized_keys", why: expect.stringContaining("от корня") },
    ]);
  });

  it("обычные имена архива проходят, в том числе «..» внутри имени", () => {
    expect(inspectTarListing(["./", "./BUILD_ID", "./static/chunks/..внешний.js"])).toEqual([]);
  });

  it("список имён читается раньше распаковки", () => {
    expect(tarListCommand("/x/.next")).toEqual(["/usr/bin/tar", "-C", "/x/.next", "-tf", "-"]);
  });

  it("команды tar — те самые, с отключённым владельцем и правами", () => {
    expect(tarFromCommand("/home/pwtask/build/.next")).toEqual([
      "/usr/bin/tar",
      "-C",
      "/home/pwtask/build/.next",
      "-cf",
      "-",
      ".",
    ]);
    expect(untarCommand("/home/dv/staging")).toEqual([
      "/usr/bin/tar",
      "-C",
      "/home/dv/staging",
      "-xf",
      "-",
      "--no-same-owner",
      "--no-same-permissions",
    ]);
  });

  it("подмена каталога идёт обменом, а не удалением по живому", () => {
    const [first] = exchangeCommands("/p/.next", "/p/.next.new", "/p/.next.old", true);
    expect(first).toEqual(["mv", "--exchange", "/p/.next.new", "/p/.next"]);
  });

  it("без --exchange — два переименования, и прежняя сборка сохраняется", () => {
    const cmds = exchangeCommands("/p/.next", "/p/.next.new", "/p/.next.old", false);
    expect(cmds).toEqual([
      ["rm", "-rf", "/p/.next.old"],
      ["mv", "/p/.next", "/p/.next.old"],
      ["mv", "/p/.next.new", "/p/.next"],
    ]);
  });

  it("ни одна команда переноса не несёт --delete", () => {
    for (const cmd of exchangeCommands("/p/.next", "/p/.next.new", "/p/.next.old", true)) {
      expect(cmd).not.toContain("--delete");
    }
  });
});
