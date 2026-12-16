// Чистый клон, заглушки секретов и чистая сборка — раздел 4 дополнения
// (ред. 6) от 2026-12-16.
//
// Смысл всей этой чистоты один: сборка, которая пойдёт на сайт, не должна
// зависеть ни от чего, что оставила после себя сессия задания. Поэтому новый
// каталог, новый клон из того же bundle, пустое окружение, свой HOME и
// выключенные хуки git. Хук `post-checkout` в клоне, который готовило само
// задание, иначе исполнялся бы от dv в момент сборки.
//
// Команды собираются здесь строками, а не разбросаны по наблюдателю: именно эти
// строки проверяются тестами, и по ним же видно, чего в них нет.

/** Переменные, которые видит сборка. Всё остальное отрезано `env -i`. */
export function buildEnv(home: string): Record<string, string> {
  return {
    HOME: home,
    // TMPDIR тот же: иначе npm и next пишут во временный каталог, который живёт
    // дольше сборки и переживает её вместе с содержимым.
    TMPDIR: home,
    PATH: "/usr/bin:/bin",
    NEXT_TELEMETRY_DISABLED: "1",
  };
}

/**
 * `env -i [-C каталог] A=1 B=2 …` — пустое окружение плюс ровно названное.
 *
 * Каталог меняет сам `env`, уже от имени pwtask: `cwd` у spawn менял бы его
 * процесс бота от имени dv, а dv в `/home/pwtask` (700) не войти — так и упала
 * проба 20261216T1037Z-dc034f («spawn sudo EACCES»).
 */
export function envPrefix(home: string, dir?: string): string[] {
  return [
    "env",
    "-i",
    ...(dir ? ["-C", dir] : []),
    ...Object.entries(buildEnv(home)).map(([k, v]) => `${k}=${v}`),
  ];
}

/**
 * git с выключенными хуками и слежением за файлами.
 *
 * `core.hooksPath=/dev/null` — потому что клон готовит задание, и хук в нём
 * исполнился бы нашими руками. `core.fsmonitor=false` — потому что демон
 * слежения переживает команду и остаётся работать в каталоге, который мы
 * вот-вот выбросим.
 */
export const GIT_SAFE = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"];

export function gitCommand(home: string, args: string[]): string[] {
  return [...envPrefix(home), "git", ...GIT_SAFE, ...args];
}

/** `npm ci` с кешем в том же свежем HOME — чужого кеша сборка не видит. */
export function npmCiCommand(home: string): string[] {
  return [...envPrefix(home), "npm", "ci", "--cache", `${home}/.npm`];
}

export function npmBuildCommand(home: string): string[] {
  return [...envPrefix(home), "npm", "run", "build"];
}

/**
 * Содержимое `.env.build` — раздел 4.
 *
 * Настоящими остаются только `NEXT_PUBLIC_*`: они и так уезжают в браузер, то
 * есть секретом не являются по определению. Всё серверное получает имя то же, а
 * значение `build-stub`. Имя сохраняется нарочно: сборка, которая падает из-за
 * отсутствия переменной, и сборка, которая вшила заглушку в страницу, — разные
 * беды, и различить их можно только если имя на месте.
 */
export const BUILD_STUB = "build-stub";

export function envBuildFrom(envLocal: string): string {
  const lines: string[] = [
    "# Окружение сборки задания — раздел 4 дополнения (ред. 6).",
    "# Настоящие значения только у NEXT_PUBLIC_*; всё серверное — заглушка.",
  ];
  for (const raw of envLocal.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const name = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue;
    lines.push(name.startsWith("NEXT_PUBLIC_") ? line : `${name}=${BUILD_STUB}`);
  }
  return `${lines.join("\n")}\n`;
}

/** Имена серверных переменных — для отчёта, когда сборка упала на заглушке. */
export function serverVarNames(envLocal: string): string[] {
  return envLocal
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#") && l.includes("="))
    .map((l) => l.slice(0, l.indexOf("=")).trim())
    .filter((n) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(n) && !n.startsWith("NEXT_PUBLIC_"));
}

/**
 * Поиск заглушки в собранном `.next` — раздел 4.
 *
 * Если `build-stub` оказался внутри сборки, значит `next.config` с полем `env:`
 * или статическая генерация вшили серверную переменную в страницу. Выложить
 * такую сборку значило бы отправить на сайт строку `build-stub` вместо ключа —
 * поэтому needs-manual, и в отчёт идут имена файлов, но не значения.
 */
export function stubGrepCommand(nextDir: string): string[] {
  return ["grep", "-rl", BUILD_STUB, nextDir];
}

/** `git rev-parse HEAD^{tree}` — то, чем сборка и патч сверяются у dv. */
export function treeHashCommand(home: string): string[] {
  return gitCommand(home, ["rev-parse", "HEAD^{tree}"]);
}
