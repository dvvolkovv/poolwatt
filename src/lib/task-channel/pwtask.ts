// Работа от имени pwtask — разделы 1, 3 и 4 дополнения (ред. 6) от 2026-12-16.
//
// Правило обмена одно и простое: dv никогда не читает и не исполняет файлы
// pwtask напрямую, а pwtask никогда ничего не пишет в `~dv`. Всё между ними
// идёт через `sudo -u pwtask` с передачей по stdin/stdout, то есть как данные,
// а не как путь, по которому что-то выполнится.
//
// Команды собраны здесь, а не в наблюдателе, потому что именно их проверяют
// тесты: «забыли -u pwtask» — это сессия задания от имени dv, и заметить это
// по поведению будет уже поздно.

import { GIT_SAFE, envPrefix } from "./build";
import type { TaskGrants } from "./grants";
import { disallowedTools } from "./grants";

export const PWTASK_USER = "pwtask";
export const PWTASK_HOME = "/home/pwtask";
export const PWTASK_CHECKOUT = "/home/pwtask/poolwatt";

/**
 * Где стоит claude — абсолютным путём, а не именем.
 *
 * `/usr/bin/claude` это ссылка на самостоятельный исполняемый файл
 * (`/usr/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe`, права
 * `rwxr-xr-x root:root`, весь путь проходим для прочих), поэтому pwtask его
 * запустит. Имя «claude» вместо пути означало бы поиск по PATH: PATH сессии мы
 * и так задаём сами, но путь, который нельзя подменить вовсе, лучше пути,
 * который просто неоткуда подменять сегодня.
 */
export const CLAUDE_BINARY = "/usr/bin/claude";

/** Любая команда от имени pwtask. Ни одна не идёт мимо этой обёртки. */
export function asPwtask(argv: string[]): string[] {
  return ["sudo", "-n", "-u", PWTASK_USER, ...argv];
}

/**
 * Сессия задания.
 *
 * `--dangerously-skip-permissions` здесь стоит потому, что спросить некого:
 * задание идёт без человека у клавиатуры. Отсюда и второй слой — список
 * `--disallowedTools`: он живёт в коде наблюдателя, а не в тексте задания, и
 * текст задания его не меняет.
 *
 * Сессия владельца не продолжается никогда: ключ сессии задания — `task:<id>`,
 * и это разные разговоры. Иначе задание читало бы переписку владельца.
 */
export function claudeSessionCommand(args: {
  taskId: string;
  grants: TaskGrants;
  /** Идентификатор сессии claude прошлого задания — для `session: resume:<id>`. */
  resumeSessionId?: string | null;
  prompt: string;
  claudeBinary?: string;
}): string[] {
  const argv = [
    args.claudeBinary ?? CLAUDE_BINARY,
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--dangerously-skip-permissions",
    "--disallowedTools",
    disallowedTools(args.grants).join(","),
  ];
  if (args.resumeSessionId) argv.push("--resume", args.resumeSessionId);
  argv.push(args.prompt);
  return asPwtask(argv);
}

/** Передать байты в файл pwtask: `… | sudo -u pwtask tee <путь>`. */
export function teeToPwtask(path: string): string[] {
  return asPwtask(["tee", path]);
}

/** Забрать байты у pwtask как данные. dv их не исполняет. */
export function catFromPwtask(path: string): string[] {
  return asPwtask(["cat", path]);
}

/**
 * Убить всё, что осталось от сессии задания, и проверить, что пусто.
 *
 * `pkill` по пользователю, а не по идентификатору процесса: задание могло
 * оставить `nohup sleep 600 &`, и такой процесс переживёт закрытие сессии.
 * Пока хоть один процесс pwtask жив, ничего не собирается и не выкладывается —
 * needs-manual.
 */
export function killPwtaskCommand(): string[] {
  return asPwtask(["pkill", "-KILL", "-u", PWTASK_USER]);
}

export function pgrepPwtaskCommand(): string[] {
  return ["pgrep", "-u", PWTASK_USER];
}

/** Обновить клон pwtask из переданного bundle. Выполняется от имени pwtask. */
export function updateCloneCommands(bundlePath: string, branch = "main"): string[][] {
  return [
    asPwtask(["git", ...GIT_SAFE, "-C", PWTASK_CHECKOUT, "fetch", bundlePath, `${branch}:${branch}`]),
    asPwtask(["git", ...GIT_SAFE, "-C", PWTASK_CHECKOUT, "checkout", "-f", branch]),
    asPwtask(["git", ...GIT_SAFE, "-C", PWTASK_CHECKOUT, "reset", "--hard", branch]),
    asPwtask(["git", ...GIT_SAFE, "-C", PWTASK_CHECKOUT, "clean", "-ffdx"]),
  ];
}

/** `git format-patch <база>..HEAD` от имени pwtask — то, что dv получит как данные. */
export function formatPatchCommand(base: string, outDir: string): string[] {
  return asPwtask([
    "git",
    ...GIT_SAFE,
    "-C",
    PWTASK_CHECKOUT,
    "format-patch",
    `${base}..HEAD`,
    "-o",
    outDir,
  ]);
}

/** Шаг чистой сборки: что запустить и в каком каталоге. */
export type BuildStep = { argv: string[]; cwd?: string; what: string };

/**
 * Чистая сборка в новом каталоге от имени pwtask — раздел 4.
 *
 * Каталог возвращается отдельным полем, а не прячется в `cd` внутри оболочки:
 * оболочки здесь нет вовсе, и это нарочно — строка, которую разбирает `sh`,
 * once и была бы тем местом, куда подставляют лишнюю команду.
 */
export function cleanBuildSteps(args: {
  home: string;
  buildDir: string;
  bundlePath: string;
  patches: string[];
  envFile: string;
}): BuildStep[] {
  const git = (rest: string[]) => asPwtask([...envPrefix(args.home), "git", ...GIT_SAFE, ...rest]);
  return [
    { argv: asPwtask(["mkdir", "-p", args.buildDir]), what: "новый каталог сборки" },
    { argv: git(["clone", args.bundlePath, args.buildDir]), what: "клон из того же bundle" },
    { argv: git(["am", ...args.patches]), cwd: args.buildDir, what: "наложение патчей" },
    { argv: git(["status", "--porcelain"]), cwd: args.buildDir, what: "дерево чистое" },
    { argv: asPwtask(["cp", args.envFile, `${args.buildDir}/.env.local`]), what: "окружение сборки" },
    {
      argv: asPwtask([...envPrefix(args.home), "npm", "ci", "--cache", `${args.home}/.npm`]),
      cwd: args.buildDir,
      what: "установка зависимостей",
    },
    {
      argv: asPwtask([...envPrefix(args.home), "npm", "run", "build"]),
      cwd: args.buildDir,
      what: "сборка",
    },
    {
      argv: asPwtask([...envPrefix(args.home), "git", ...GIT_SAFE, "rev-parse", "HEAD^{tree}"]),
      cwd: args.buildDir,
      what: "built-from",
    },
  ];
}
