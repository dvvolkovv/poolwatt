// Выкладка задания — раздел 6 дополнения (ред. 6) от 2026-12-16.
//
// Порядок здесь важнее каждого отдельного шага. Сначала всё, что может
// отказать, не тронув ничего у dv: право, список файлов, имена процессов.
// Потом сверка дерева с тем, что собрал pwtask, — и только после неё push и
// подмена `.next`. Если дерево не сошлось, у dv не меняется вовсе ничего: это
// значит, что патч и сборка — про разный код, и выкладывать нечего.
//
// Ни один шаг не исполняет ничего из каталога pwtask. Оттуда приходят только
// данные: патчи, байты `.next` и строка `built-from`.

import { migrationsTouched, needsManualFor } from "./deploy-guard";
import { allowedRestarts, refusedRestarts, type TaskGrants } from "./grants";
import { GIT_SAFE } from "./build";
import type { TaskHeader } from "./header";
import { exchangeCommands, inspectStaging, inspectTarListing, untarCommand } from "./staging";

export type RunResult = { stdout: string; stderr: string; exitCode: number };

export type DeployDeps = {
  /** Корень боевого дерева dv. */
  root: string;
  run(argv: string[], opts?: { cwd?: string; input?: Buffer }): Promise<RunResult>;
  /** Новый пустой каталог у dv под распакованный `.next`. */
  makeStaging(): Promise<string>;
  removeStaging(dir: string): Promise<void>;
  /** Байты `.next` от pwtask, уже полученные как данные. */
  readNextArchive(): Promise<Buffer>;
  listArchiveNames(archive: Buffer): Promise<string[]>;
  notify(text: string): Promise<void>;
  log(line: string): void;
  hasMvExchange(): Promise<boolean>;
};

export type DeployInput = {
  header: TaskHeader;
  grants: TaskGrants;
  /** Пути патчей у dv — их `git am` и накладывает. */
  patches: string[];
  /** Что патч трогает, как это печатает `git diff --name-only`. */
  changedFiles: string[];
  /** `git rev-parse HEAD^{tree}` из чистой сборки pwtask. */
  builtFromTree: string;
  /** Сводка изменений для уведомления владельцу. */
  diffStat: string;
};

export type DeployOutcome = {
  state: "done" | "needs-manual";
  reason?: string;
  restarted: string[];
  migrated: boolean;
};

function manual(reason: string): DeployOutcome {
  return { state: "needs-manual", reason, restarted: [], migrated: false };
}

export async function deployTask(
  deps: DeployDeps,
  input: DeployInput,
): Promise<DeployOutcome> {
  const { header, grants } = input;

  // ── Отказы, которые ничего не трогают ────────────────────────────────────
  if (!grants.deploy) {
    return manual("в шапке нет права «выкладка»");
  }
  if (!header.deploy) {
    return manual("в шапке нет строки deploy: push+restart");
  }

  const blocked = needsManualFor(input.changedFiles, grants);
  if (blocked.length) {
    return manual(
      `патч трогает то, что выкладывается только руками: ${blocked
        .map((b) => `${b.path} (${b.why})`)
        .join("; ")}`,
    );
  }

  const refused = refusedRestarts(header);
  if (refused.length) {
    return manual(`в шапке названы процессы не из списка сайта: ${refused.join(", ")}`);
  }

  const restarts = allowedRestarts(header);

  // Уведомление идёт до выкладки и ответа не ждёт — раздел 6. Недоступный
  // Telegram выкладку не останавливает: иначе молчание мессенджера решало бы,
  // идти ли коду на сайт.
  try {
    await deps.notify(
      [
        `Задание Trientes ${header.id}: выкладываю.`,
        input.diffStat.trim(),
        `Файлы: ${input.changedFiles.join(", ")}`,
        `Перезапуск: ${restarts.join(", ") || "нет"}`,
      ].join("\n"),
    );
  } catch (error) {
    deps.log(
      `[deploy] уведомление не ушло: ${error instanceof Error ? error.message : error}`,
    );
  }

  // ── Патчи у dv ───────────────────────────────────────────────────────────
  const am = await deps.run(
    ["env", "-i", `HOME=${"/home/dv"}`, "PATH=/usr/bin:/bin", "git", ...GIT_SAFE, "am", ...input.patches],
    { cwd: deps.root },
  );
  if (am.exitCode !== 0) {
    return manual(`git am не прошёл: ${am.stderr.slice(0, 300)}`);
  }

  // ── Сверка дерева ────────────────────────────────────────────────────────
  const tree = await deps.run(
    ["env", "-i", "HOME=/home/dv", "PATH=/usr/bin:/bin", "git", ...GIT_SAFE, "rev-parse", "HEAD^{tree}"],
    { cwd: deps.root },
  );
  const here = tree.stdout.trim();
  if (tree.exitCode !== 0 || !here) {
    return manual("своё дерево прочитать не удалось");
  }
  if (here !== input.builtFromTree.trim()) {
    // Патч и сборка про разный код. Выкладывать нельзя ничего: на сайт ушло бы
    // одно, а в репозиторий — другое.
    return manual(`дерево не сошлось с built-from: ${here} ≠ ${input.builtFromTree.trim()}`);
  }

  // ── Перенос .next ────────────────────────────────────────────────────────
  const archive = await deps.readNextArchive();

  // Имена — до распаковки: «..» и путь от корня видно только здесь.
  const names = await deps.listArchiveNames(archive);
  const badNames = inspectTarListing(names);
  if (badNames.length) {
    return manual(
      `в архиве .next недопустимые пути: ${badNames.map((b) => `${b.path} (${b.why})`).join("; ")}`,
    );
  }

  const staging = await deps.makeStaging();
  const untar = await deps.run(untarCommand(staging), { input: archive });
  if (untar.exitCode !== 0) {
    await deps.removeStaging(staging);
    return manual(`распаковка .next не удалась: ${untar.stderr.slice(0, 200)}`);
  }

  const findings = inspectStaging(staging);
  if (findings.length) {
    // Удалить staging и не трогать у dv ничего — раздел 6 дословно.
    await deps.removeStaging(staging);
    return manual(
      `в распакованном .next нашлось недопустимое: ${findings
        .map((f) => `${f.path} (${f.why})`)
        .join("; ")}`,
    );
  }

  const live = `${deps.root}/.next`;
  const next = `${deps.root}/.next.new`;
  const old = `${deps.root}/.next.old`;
  const moved = await deps.run(["mv", staging, next]);
  if (moved.exitCode !== 0) {
    await deps.removeStaging(staging);
    return manual("не удалось переставить staging в .next.new");
  }

  for (const argv of exchangeCommands(live, next, old, await deps.hasMvExchange())) {
    const step = await deps.run(argv);
    if (step.exitCode !== 0) {
      return manual(`подмена .next не удалась на «${argv.join(" ")}»: ${step.stderr.slice(0, 200)}`);
    }
  }

  // ── Миграции ─────────────────────────────────────────────────────────────
  let migrated = false;
  if (migrationsTouched(input.changedFiles)) {
    if (!grants.migrations) {
      return manual("патч трогает prisma/migrations, а слова «миграции» в шапке нет");
    }
    const migrate = await deps.run(["npx", "prisma", "migrate", "deploy"], { cwd: deps.root });
    if (migrate.exitCode !== 0) {
      return manual(`prisma migrate deploy не прошёл: ${migrate.stderr.slice(0, 300)}`);
    }
    migrated = true;
    deps.log(`[deploy] ${header.id}: миграции накатил dv после am`);
  }

  // ── Push и перезапуск ────────────────────────────────────────────────────
  const push = await deps.run(
    ["env", "-i", "HOME=/home/dv", "PATH=/usr/bin:/bin", "git", ...GIT_SAFE, "push"],
    { cwd: deps.root },
  );
  if (push.exitCode !== 0) {
    return manual(`push не прошёл: ${push.stderr.slice(0, 300)}`);
  }

  const restarted: string[] = [];
  for (const name of restarts) {
    const r = await deps.run(["pm2", "restart", name]);
    if (r.exitCode !== 0) {
      return {
        state: "needs-manual",
        reason: `перезапуск ${name} не прошёл: ${r.stderr.slice(0, 200)}`,
        restarted,
        migrated,
      };
    }
    restarted.push(name);
  }

  return { state: "done", restarted, migrated };
}
