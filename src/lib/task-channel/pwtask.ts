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
/** Куда dv передаёт bundle своего main — `sudo -u pwtask tee`, как данные. */
export const PWTASK_BUNDLE = "/home/pwtask/poolwatt.bundle";

/**
 * Окружение сессии задания. Ставит его `env -i` уже от имени pwtask: токен
 * Telegram, ключ OpenAI и строка подключения к боевой базе в него не попадают.
 * NODE_ENV — не «production»: иначе `npm install` в задании вырезает
 * devDependencies (известная ловушка CLAUDE.md).
 */
export const SESSION_ENV: Record<string, string> = {
  HOME: PWTASK_HOME,
  PATH: "/usr/bin:/bin",
  LANG: "C.UTF-8",
  NODE_ENV: "development",
  // Ред. 9: npm и npx без сети, пока сессия их не переопределит (второй слой),
  // и claude без необязательных вызовов наружу.
  npm_config_offline: "true",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
};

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

/**
 * Окружение самих spawn и execFile бота от имени dv: только PATH. Для sudo оно и
 * так сбрасывается, а окружение сессии задания ставит `env -i` внутри команды.
 *
 * Приведение типа — ровно здесь и нигде больше (ред. 8в). Типы Next дописывают в
 * NodeJS.ProcessEnv обязательный `NODE_ENV`, и `{ PATH }` без него не подходил
 * ни под одну перегрузку spawn/execFile: tsc давал 27 ошибок, а tsx и vitest
 * типов не проверяют. NODE_ENV не дописываем нарочно — окружение порождённых
 * процессов должно оставаться минимальным. Содержимое держит тест, раз тип
 * его больше не держит; объект заморожен.
 */
export const DV_SPAWN_ENV = Object.freeze({ PATH: "/usr/bin:/bin" }) as unknown as NodeJS.ProcessEnv;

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
  // Каталог меняет `env -C` от имени pwtask, а не `cwd` у spawn от имени dv:
  // dv в /home/pwtask (700) не войти — правка канала от 16.12, пункт 1.
  const argv = [
    "/usr/bin/env",
    "-i",
    "-C",
    PWTASK_CHECKOUT,
    ...Object.entries(SESSION_ENV).map(([k, v]) => `${k}=${v}`),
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
  // "--" — конец ключей. `--disallowedTools` у claude вариадический и съедал
  // следующий довод: проба 20261216T1434Z-30ff0b упала «Input must be provided
  // … as a prompt argument». После "--" текст задания — всегда позиционный
  // prompt, даже если начинается с «-».
  argv.push("--", args.prompt);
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

/**
 * bundle ветки main — от имени dv, в своём же дереве. Именно `main`, а не HEAD:
 * если дерево dv окажется на другой ветке, задание не получит её код под
 * именем main (условие dex-53 от 16.12). Выход идёт в stdin
 * `teeToPwtask(PWTASK_BUNDLE)`; dv внутрь репозитория pwtask не заходит.
 */
export function bundleCommand(root: string): string[] {
  return ["git", ...GIT_SAFE, "-C", root, "bundle", "create", "-", "refs/heads/main"];
}

/**
 * Подготовить клон pwtask из bundle перед сессией — от имени pwtask, без `cwd`:
 * каталог называет `git -C`. `git init` на месте существующего клона ничего не
 * ломает, поэтому первый раз и следующие идут одной дорогой. `fetch … main`
 * кладёт вершину main из bundle в FETCH_HEAD, а `checkout -B main` ставит на
 * неё ветку даже тогда, когда main уже выписан (fetch в выписанную ветку git
 * бы отказал).
 */
export function prepareCloneCommands(bundlePath: string = PWTASK_BUNDLE): string[][] {
  const git = (rest: string[]) => asPwtask([...envPrefix(PWTASK_HOME), "git", ...GIT_SAFE, ...rest]);
  return [
    git(["init", "-q", PWTASK_CHECKOUT]),
    git(["-C", PWTASK_CHECKOUT, "fetch", "-q", bundlePath, "refs/heads/main"]),
    git(["-C", PWTASK_CHECKOUT, "checkout", "-q", "-f", "-B", "main", "FETCH_HEAD"]),
    git(["-C", PWTASK_CHECKOUT, "clean", "-q", "-ffdx"]),
  ];
}

/**
 * git от имени pwtask после сессии читает репозиторий агента — а с ним его
 * `.git/config` и `~/.gitconfig`. Агент мог вписать туда `log.showSignature` и
 * `gpg.program` (или `gpg.ssh.program`): это запуск его кода уже после конца
 * сессии. Ключи `-c` командной строки старше любых файлов настроек, а окружение
 * (`GIT_CONFIG_*`) и так чистое — `env -i` (ред. 8б, dex-53).
 */
export const GIT_AFTER_SESSION = [
  "--no-pager",
  ...GIT_SAFE,
  "-c",
  "log.showSignature=false",
  "-c",
  "gpg.program=/bin/false",
  "-c",
  "gpg.ssh.program=/bin/false",
  "-c",
  "gpg.x509.program=/bin/false",
  "-c",
  "core.pager=cat",
];

/** Вершина клона pwtask — база, от которой считаются коммиты сессии. */
export function cloneHeadCommand(): string[] {
  return asPwtask([
    ...envPrefix(PWTASK_HOME),
    "git",
    ...GIT_AFTER_SESSION,
    "-C",
    PWTASK_CHECKOUT,
    "rev-parse",
    "HEAD",
  ]);
}

/**
 * Коммиты сессии после базы — `<короткий sha> <тема>`, не больше 50. Это данные
 * для отчёта владельцу (ред. 8), dv их не исполняет.
 */
export function sessionCommitsCommand(base: string): string[] {
  if (!/^[0-9a-f]{40}$/.test(base)) throw new Error("база — полный sha");
  return asPwtask([
    ...envPrefix(PWTASK_HOME),
    "git",
    ...GIT_AFTER_SESSION,
    "-C",
    PWTASK_CHECKOUT,
    "log",
    "--format=%h %s",
    "-n",
    "50",
    `${base}..HEAD`,
  ]);
}

/** `git format-patch <база>..HEAD` от имени pwtask — то, что dv получит как данные. */
export function formatPatchCommand(base: string, outDir: string): string[] {
  return asPwtask([
    ...envPrefix(PWTASK_HOME),
    "git",
    ...GIT_AFTER_SESSION,
    "-C",
    PWTASK_CHECKOUT,
    "format-patch",
    `${base}..HEAD`,
    "-o",
    outDir,
  ]);
}

/** Шаг чистой сборки. Каталога у шага нет: его называет `env -C` внутри argv. */
export type BuildStep = { argv: string[]; what: string };

/**
 * Чистая сборка в новом каталоге от имени pwtask — раздел 4.
 *
 * Каталог меняет `env -C` уже от имени pwtask — не `cd` в оболочке (оболочки
 * здесь нет вовсе, и это нарочно: строка, которую разбирает `sh`, и была бы
 * тем местом, куда подставляют лишнюю команду) и не `cwd` у spawn от имени dv
 * (dv в /home/pwtask не войти).
 */
export function cleanBuildSteps(args: {
  home: string;
  buildDir: string;
  bundlePath: string;
  patches: string[];
  envFile: string;
}): BuildStep[] {
  const git = (rest: string[]) => asPwtask([...envPrefix(args.home), "git", ...GIT_SAFE, ...rest]);
  const inBuild = (rest: string[]) => asPwtask([...envPrefix(args.home, args.buildDir), ...rest]);
  return [
    { argv: asPwtask(["mkdir", "-p", args.buildDir]), what: "новый каталог сборки" },
    { argv: git(["clone", args.bundlePath, args.buildDir]), what: "клон из того же bundle" },
    { argv: inBuild(["git", ...GIT_SAFE, "am", ...args.patches]), what: "наложение патчей" },
    { argv: inBuild(["git", ...GIT_SAFE, "status", "--porcelain"]), what: "дерево чистое" },
    { argv: asPwtask(["cp", args.envFile, `${args.buildDir}/.env.local`]), what: "окружение сборки" },
    { argv: inBuild(["npm", "ci", "--cache", `${args.home}/.npm`]), what: "установка зависимостей" },
    { argv: inBuild(["npm", "run", "build"]), what: "сборка" },
    { argv: inBuild(["git", ...GIT_SAFE, "rev-parse", "HEAD^{tree}"]), what: "built-from" },
  ];
}
