// Канал заданий внутри процесса бота — разделы 3, 7 и 9 дополнения (ред. 6)
// от 2026-12-16.
//
// Отдельного процесса pm2 у канала нет и не будет: канал не должен уметь
// подниматься сам, у него нет своей жизни отдельно от бота. Здесь — настоящие
// руки для `TaskChannel`: каталог, опрос раз в тридцать секунд, запуск сессии
// от имени pwtask и уведомления в Telegram.
//
// Сам порядок решений живёт в `src/lib/task-channel/observer.ts` и проверяется
// тестами. Тут только то, что к настоящей системе прикручено.

import { execFile, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { InvalidNames, archiveTask } from "../src/lib/task-channel/archive";
import { SeenJournal } from "../src/lib/task-channel/seen";
import { ChannelSwitch } from "../src/lib/task-channel/switch";
import { TaskOutbox } from "../src/lib/task-channel/status";
import { TaskChannel, sessionOutcomeFromClose, type SessionOutcome } from "../src/lib/task-channel/observer";
import {
  DV_SPAWN_ENV,
  PWTASK_BUNDLE,
  bundleCommand,
  claudeSessionCommand,
  cloneHeadCommand,
  killPwtaskCommand,
  pgrepPwtaskCommand,
  prepareCloneCommands,
  sessionCommitsCommand,
  teeToPwtask,
} from "../src/lib/task-channel/pwtask";
import type { ClaudeLock } from "./lock";

const execFileAsync = promisify(execFile);

/** Раз в тридцать секунд — раздел 3. */
export const POLL_MS = 30_000;

export type ChannelWiring = {
  root: string;
  lock: ClaudeLock;
  notify: (text: string, full?: string) => Promise<void>;
};

/** Где лежит доверенный ключ. Вне репозитория — раздел 2. */
export function allowedSignersPath(): string {
  return join(homedir(), ".config", "poolwatt-channel", "allowed_signers");
}

export class BotTaskChannel {
  private readonly channel: TaskChannel;
  private readonly switcher: ChannelSwitch;
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;
  /** Процесс идущей сессии — чтобы `/cancel_task` мог его прервать. */
  private live: { taskId: string; kill: (signal: NodeJS.Signals) => void } | null = null;
  /** Ключи сессий claude прошлых заданий — для `session: resume:<id>`. */
  private readonly sessionIds = new Map<string, string>();

  constructor(private readonly wiring: ChannelWiring) {
    const tasksDir = join(wiring.root, "inbox", "tasks");
    const invalid = new InvalidNames(InvalidNames.pathFor(wiring.root));
    this.switcher = new ChannelSwitch(ChannelSwitch.pathFor(wiring.root));

    this.channel = new TaskChannel({
      root: wiring.root,
      tasksDir,
      allowedSigners: allowedSignersPath(),
      principal: "trientes",
      namespace: "poolwatt-task",
      seen: new SeenJournal(SeenJournal.pathFor(wiring.root)),
      outbox: new TaskOutbox(wiring.root),
      now: () => new Date(),
      isEnabled: () => this.switcher.isEnabled(),
      listTaskIds: () => {
        if (!existsSync(tasksDir)) return [];
        return readdirSync(tasksDir)
          .filter((f) => f.endsWith(".task.md"))
          .map((f) => f.replace(/\.task\.md$/, ""));
      },
      lockIsBusy: () => wiring.lock.isBusy(),
      acquireLock: (taskId) => wiring.lock.acquire({ kind: "task", taskId }),
      releaseLock: (taskId) => wiring.lock.release({ kind: "task", taskId }),
      runSession: (args) =>
        this.runSession({
          taskId: args.header.id,
          resumeSessionId:
            args.header.session.kind === "resume"
              ? (this.sessionIds.get(args.header.session.taskId) ?? null)
              : null,
          grants: args.grants,
          prompt: args.prompt,
          timeoutMs: args.timeoutMs,
        }),
      killPwtask: async () => {
        await execFileAsync(killPwtaskCommand()[0], killPwtaskCommand().slice(1), {
          env: DV_SPAWN_ENV,
        }).catch(() => {
          // `pkill` без единой жертвы возвращает 1. Это не ошибка, а пустота.
        });
      },
      pwtaskProcessesLeft: async () => {
        const [cmd, ...rest] = pgrepPwtaskCommand();
        try {
          const { stdout } = await execFileAsync(cmd, rest, { env: DV_SPAWN_ENV });
          return stdout.split("\n").map((l) => l.trim()).filter(Boolean);
        } catch (error) {
          // `pgrep` без совпадений — код 1 и пустой вывод. Это и есть «пусто».
          const code = (error as { code?: number }).code;
          if (code === 1) return [];
          throw error;
        }
      },
      notify: wiring.notify,
      log: (line) => console.log(line),
      archive: (id) => {
        archiveTask(wiring.root, tasksDir, id);
      },
      firstInvalidName: (name) => invalid.firstTime(name),
    });
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), POLL_MS);
    // Не ждать первой полминуты: задание могло лежать и до запуска бота.
    void this.tick();
    console.log(
      `[channel] канал заданий включён: ${this.switcher.isEnabled() ? "on" : "off"}, опрос раз в ${POLL_MS / 1000} с`,
    );
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** Состояние для `/channel status`. */
  statusLine(): string {
    const running = this.channel.running();
    return [
      `канал: ${this.switcher.isEnabled() ? "on" : "off"}`,
      running ? `идёт задание ${running}` : "заданий не идёт",
      `опрос раз в ${POLL_MS / 1000} с`,
    ].join("; ");
  }

  setEnabled(on: boolean): void {
    this.switcher.set(on);
  }

  /** `/cancel_task <id>`: снять из очереди и прервать идущую сессию. */
  cancel(taskId: string): boolean {
    this.channel.cancel(taskId);
    if (this.live?.taskId === taskId) {
      this.live.kill("SIGTERM");
      return true;
    }
    return false;
  }

  private async tick(): Promise<void> {
    // Два обхода разом не нужны: замок один, и задание берётся по одному.
    if (this.ticking) return;
    this.ticking = true;
    try {
      await this.channel.tick();
    } catch (error) {
      console.error("[channel] обход упал:", error instanceof Error ? error.message : error);
    } finally {
      this.ticking = false;
    }
  }

  /**
   * Клон pwtask из bundle своего main — перед каждой сессией.
   *
   * dv делает bundle в своём дереве и отдаёт байты в `sudo -u pwtask tee`;
   * дальше всё от имени pwtask и без `cwd` (каталог называет `git -C`). Ни один
   * spawn здесь не входит в /home/pwtask от имени dv.
   */
  private prepareClone(): Promise<{ ok: true; base: string } | { ok: false; reason: string }> {
    const [bcmd, ...bargs] = bundleCommand(this.wiring.root);
    const [tcmd, ...targs] = teeToPwtask(PWTASK_BUNDLE);
    const piped = new Promise<string | null>((resolve) => {
      const tee = spawn(tcmd, targs, { env: DV_SPAWN_ENV, stdio: ["pipe", "ignore", "pipe"] });
      const git = spawn(bcmd, bargs, { env: DV_SPAWN_ENV, stdio: ["ignore", "pipe", "pipe"] });
      let err = "";
      const keep = (chunk: Buffer) => {
        err = (err + chunk.toString("utf8")).slice(-600);
      };
      git.stderr!.on("data", keep);
      tee.stderr!.on("data", keep);
      git.stdout!.pipe(tee.stdin!);
      let gitCode: number | null = null;
      git.on("error", (e) => resolve(`bundle: ${e.message}`));
      tee.on("error", (e) => resolve(`tee: ${e.message}`));
      git.on("close", (code) => {
        gitCode = code;
      });
      tee.on("close", (code) => {
        if (gitCode !== 0) resolve(`bundle: код ${gitCode}; ${err.trim()}`);
        else if (code !== 0) resolve(`tee: код ${code}; ${err.trim()}`);
        else resolve(null);
      });
    });
    return piped.then(async (bundleError) => {
      if (bundleError) return { ok: false as const, reason: bundleError };
      for (const [cmd, ...rest] of prepareCloneCommands(PWTASK_BUNDLE)) {
        try {
          await execFileAsync(cmd, rest, { env: DV_SPAWN_ENV, maxBuffer: 4 * 1024 * 1024 });
        } catch (error) {
          const stderr = String((error as { stderr?: string }).stderr ?? "").trim().slice(-400);
          return { ok: false as const, reason: `${rest.slice(-4).join(" ")}: ${stderr || (error as Error).message}` };
        }
      }
      // База для отчёта: коммиты сессии считаются от неё (ред. 8).
      try {
        const [hcmd, ...hargs] = cloneHeadCommand();
        const { stdout } = await execFileAsync(hcmd, hargs, { env: DV_SPAWN_ENV, timeout: 30_000 });
        const base = stdout.trim();
        if (!/^[0-9a-f]{40}$/.test(base)) return { ok: false as const, reason: "вершина клона не sha" };
        return { ok: true as const, base };
      } catch (error) {
        return { ok: false as const, reason: `rev-parse: ${(error as Error).message.slice(0, 200)}` };
      }
    });
  }

  /** Коммиты сессии после базы — как данные, от имени pwtask. Сбой — пустой список. */
  private async sessionCommits(base: string): Promise<string[]> {
    try {
      const [cmd, ...rest] = sessionCommitsCommand(base);
      const { stdout } = await execFileAsync(cmd, rest, {
        env: DV_SPAWN_ENV,
        maxBuffer: 1024 * 1024,
        timeout: 30_000,
      });
      return stdout.split("\n").map((l) => l.trim()).filter(Boolean);
    } catch {
      return [];
    }
  }

  /**
   * Сессия задания от имени pwtask.
   *
   * Тайм-аут раздела 3: SIGTERM, через тридцать секунд SIGKILL. Тридцать, а не
   * пять: задание может дописывать отчёт, и обрывать его на полуслове значит
   * терять единственное, что от сессии остаётся.
   */
  private async runSession(args: {
    taskId: string;
    resumeSessionId: string | null;
    grants: Parameters<typeof claudeSessionCommand>[0]["grants"];
    prompt: string;
    timeoutMs: number;
  }): Promise<SessionOutcome> {
    const prepared = await this.prepareClone();
    if (!prepared.ok) {
      return {
        exitCode: 125,
        finalText: `клон pwtask не подготовлен: ${prepared.reason}`,
        claudeSessionId: null,
        timedOut: false,
        cancelled: false,
      };
    }

    const [cmd, ...argv] = claudeSessionCommand({
      taskId: args.taskId,
      grants: args.grants,
      resumeSessionId: args.resumeSessionId,
      prompt: args.prompt,
    });

    return new Promise<SessionOutcome>((resolve) => {
      // Без cwd: каталог клона меняет `env -C` уже от имени pwtask. cwd здесь
      // менял бы его процесс бота от имени dv, а dv в /home/pwtask (700) не войти —
      // так упала проба 20261216T1037Z-dc034f («spawn sudo EACCES»). Окружение
      // сессии ставит `env -i` внутри команды (SESSION_ENV): токен Telegram,
      // ключ OpenAI и строка подключения к боевой базе туда не попадают.
      const child = spawn(cmd, argv, {
        env: DV_SPAWN_ENV,
        stdio: ["ignore", "pipe", "pipe"] as const,
      });

      let finalText = "";
      let claudeSessionId: string | null = null;
      let timedOut = false;
      let cancelled = false;

      this.live = {
        taskId: args.taskId,
        kill: (signal) => {
          cancelled = true;
          child.kill(signal);
        },
      };

      const lines = createInterface({ input: child.stdout! });
      lines.on("line", (line) => {
        try {
          const event = JSON.parse(line) as {
            type?: string;
            session_id?: string;
            result?: string;
          };
          if (event.session_id && !claudeSessionId) claudeSessionId = event.session_id;
          if (typeof event.result === "string") finalText += event.result;
        } catch {
          // Не строка JSON — не событие. Поток claude мешает их с мусором.
        }
      });

      let stderr = "";
      child.stderr!.on("data", (chunk: Buffer) => {
        stderr = (stderr + chunk.toString("utf8")).slice(-4000);
      });

      const hard = setTimeout(() => {
        timedOut = true;
        child.kill("SIGTERM");
        setTimeout(() => {
          if (child.exitCode === null) child.kill("SIGKILL");
        }, 30_000);
      }, args.timeoutMs);

      child.on("close", (code: number | null, signal: NodeJS.Signals | null) => {
        clearTimeout(hard);
        this.live = null;
        if (claudeSessionId) this.sessionIds.set(args.taskId, claudeSessionId);
        // Ред. 8: код null — это не ноль. Процесс, ушедший по сигналу, отдаёт
        // code === null и signal; раньше `code ?? 0` делал из этого done.
        void this.sessionCommits(prepared.base).then((commits) =>
          resolve(
            sessionOutcomeFromClose({
              code,
              signal,
              finalText,
              stderr,
              claudeSessionId,
              timedOut,
              cancelled,
              commits,
            }),
          ),
        );
      });

      child.on("error", (error) => {
        clearTimeout(hard);
        this.live = null;
        resolve({
          exitCode: 127,
          finalText: `сессию не удалось запустить: ${error.message}`,
          claudeSessionId: null,
          timedOut: false,
          cancelled: false,
        });
      });
    });
  }
}
