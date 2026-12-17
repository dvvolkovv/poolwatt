// Наблюдатель канала — разделы 3, 7 и 9 дополнения (ред. 6) от 2026-12-16.
//
// Живёт внутри процесса `poolwatt-bot`, без нового процесса pm2: канал не
// должен уметь подниматься сам по себе, и у него нет своей жизни отдельно от
// бота. Раз в тридцать секунд он смотрит в `inbox/tasks/`, берёт только полную
// пару файлов и ведёт её по состояниям.
//
// Всё, что умеет внешний мир, передано снаружи (`ChannelDeps`). Это не ради
// красоты: иначе ни тайм-аут, ни отмену, ни «процесс pwtask остался после
// сессии» не проверить, не запуская настоящую сессию claude от настоящего
// пользователя.

import { TASK_ID_RE } from "./archive";
import { taskSummary } from "./notify-text";
import { acceptTask, pairIsComplete } from "./intake";
import { checkGrants, preamble, type TaskGrants } from "./grants";
import type { TaskHeader } from "./header";
import type { SeenJournal } from "./seen";
import { TaskOutbox, type TaskState } from "./status";

export type SessionOutcome = {
  /** -1 — кода нет вовсе (процесс ушёл по сигналу или пропал). */
  exitCode: number;
  finalText: string;
  claudeSessionId: string | null;
  timedOut: boolean;
  cancelled: boolean;
  /**
   * Сигнал, которым кончилась сессия (`SIGKILL`, `SIGTERM`), или `null`.
   * Ред. 8: убитая сессия — не done (проба 20261216T1451Z-135ffe ушла в
   * done/0 после pkill, потому что код null считался нулём).
   */
  signal?: string | null;
  /** Коммиты сессии в клоне pwtask после базы — для отчёта владельцу. */
  commits?: string[];
};

/**
 * Исход сессии по событию `close` дочернего процесса.
 *
 * Вынесено из бота, чтобы ловушка была под тестом: процесс, ушедший по
 * сигналу, отдаёт `code === null` и имя сигнала. Прежнее `code ?? 0` делало из
 * убитой сессии done с кодом 0 — так 16.12 и ушло ложное «done» владельцу.
 */
export function sessionOutcomeFromClose(args: {
  code: number | null;
  signal: string | null;
  finalText: string;
  stderr: string;
  claudeSessionId: string | null;
  timedOut: boolean;
  cancelled: boolean;
  commits: string[];
}): SessionOutcome {
  return {
    exitCode: args.code ?? -1,
    signal: args.signal ?? null,
    finalText: args.finalText || args.stderr.slice(-1500),
    claudeSessionId: args.claudeSessionId,
    timedOut: args.timedOut,
    cancelled: args.cancelled && !args.timedOut,
    commits: args.commits,
  };
}

export type ChannelDeps = {
  /** Корень проекта: от него считаются `outbox/` и `var/task-channel/`. */
  root: string;
  tasksDir: string;
  allowedSigners: string;
  principal: string;
  namespace: string;
  seen: SeenJournal;
  outbox: TaskOutbox;
  now(): Date;
  /** Канал включён — состояние выключателя читается на каждом обходе. */
  isEnabled(): boolean;
  /** Идентификаторы заданий в каталоге, без расширений. */
  listTaskIds(): string[];
  /** Общий замок бота. Задание ждёт, пока идёт сессия владельца. */
  lockIsBusy(): boolean;
  acquireLock(taskId: string): boolean;
  releaseLock(taskId: string): void;
  /** Запуск сессии задания от имени pwtask. */
  runSession(args: {
    header: TaskHeader;
    grants: TaskGrants;
    prompt: string;
    timeoutMs: number;
  }): Promise<SessionOutcome>;
  /** Убить всё, что осталось от pwtask, и назвать то, что уцелело. */
  killPwtask(): Promise<void>;
  pwtaskProcessesLeft(): Promise<string[]>;
  /**
   * Уведомление владельцу. Падение Telegram работу не останавливает.
   * `text` — шапка, годится в любой чат; `full` — развёрнутый итог, только в
   * личные чаты допущенных людей (ред. 8б, `routeTaskNotice`).
   */
  notify(text: string, full?: string): Promise<void>;
  log(line: string): void;
  /**
   * Убрать решённую пару из очереди в `inbox/tasks-done/<id>/` — правка канала
   * от 16.12, пункт 2. Зовётся для каждого решения: и принятого, и отклонённого.
   */
  archive(id: string): void;
  /** Имена не по `TASK_ID_RE`: `true` — встречено впервые, сказать один раз. */
  firstInvalidName(name: string): boolean;
  /**
   * Что делать после удачной сессии — раздел 4 и раздел 6: забрать патчи как
   * данные, собрать начисто в новом каталоге, сверить дерево и, если право
   * названо, выложить.
   *
   * Необязательна нарочно. Пока `sudo -u pwtask` у dv закрыт, задание доходит
   * до конца сессии и дальше не идёт — и это видно по состоянию, а не по
   * молчанию. Подставить сюда заглушку — значит проверить порядок решений, не
   * трогая ни боевое дерево, ни чужого пользователя.
   */
  finishTask?(args: {
    header: TaskHeader;
    grants: TaskGrants;
    sessionText: string;
  }): Promise<{ state: "done" | "needs-manual"; reason?: string }>;
};

/** Что делать после конца сессии — для отчёта и для следующих шагов. */
export type TaskResult = { id: string; state: TaskState; reason?: string };

/** Принятое задание, которое ждёт замка. Файлов в очереди у него уже нет. */
type Waiting = { header: TaskHeader; body: string; grants: TaskGrants; firstLine: string };

export class TaskChannel {
  /** Задания, которые владелец попросил прервать. */
  private cancelled = new Set<string>();
  private busyWith: string | null = null;
  /**
   * Принятые, но ждущие замка. Держатся в памяти, а не в очереди: файлы уже
   * вынесены, а журнал повторов уже помнит id — второй приём отказал бы.
   */
  private readonly waiting = new Map<string, Waiting>();

  constructor(private readonly deps: ChannelDeps) {}

  /** Над чем канал работает прямо сейчас. */
  running(): string | null {
    return this.busyWith;
  }

  /** `/cancel_task <id>`. Задание в очереди снимается, идущее — прерывается. */
  cancel(taskId: string): void {
    this.cancelled.add(taskId);
  }

  /**
   * Один обход каталога. Берётся одно задание за раз: замок всё равно один, и
   * очередь из двух заданий подряд ничем не лучше очереди из одного.
   */
  async tick(): Promise<TaskResult | null> {
    const names = this.deps.listTaskIds();

    // Имя не по правилу id в путь не ставится и никуда не переносится; о нём
    // говорится один раз за всё время, а дальше — тишина.
    for (const name of names.filter((n) => !TASK_ID_RE.test(n))) {
      if (!this.deps.firstInvalidName(name)) continue;
      const reason = `имя файла задания не по правилу id (длина ${name.length})`;
      await this.safeNotify(`Задание Trientes отклонено: ${reason}`);
      this.deps.log(`[channel] файл задания отклонён: ${reason}`);
    }

    // Сначала то, что уже принято и ждёт замка.
    const queued = [...this.waiting.keys()].sort()[0];
    if (queued) return this.run(queued, this.waiting.get(queued)!);

    const ids = names
      .filter((n) => TASK_ID_RE.test(n))
      .filter((id) => pairIsComplete(this.deps.tasksDir, id));
    if (!ids.length) return null;

    const id = ids.sort()[0];
    return this.handle(id);
  }

  private async handle(id: string): Promise<TaskResult> {
    const { deps } = this;

    const intake = acceptTask({
      dir: deps.tasksDir,
      fileId: id,
      allowedSigners: deps.allowedSigners,
      principal: deps.principal,
      namespace: deps.namespace,
      seen: deps.seen,
      now: deps.now(),
      enabled: deps.isEnabled(),
    });

    // Решение принято — пара уходит из очереди, какой бы она ни была. Иначе
    // следующий обход разберёт её снова (правка канала от 16.12, пункт 2).
    deps.archive(id);

    if (intake.state === "refused") {
      if (intake.duplicate) {
        // Повтор — не новое задание: ни outbox, ни Telegram, одна строка в лог.
        deps.log(`[channel] ${id} отклонено: ${intake.reason}`);
        return { id, state: "refused", reason: intake.reason };
      }
      // Отказ — тоже ответ, и он записывается: иначе команда Trientes не узнает,
      // почему задание молчит. В журнал повторов такое задание не идёт: отказ по
      // просроченному сроку не должен закрывать дорогу исправленному файлу.
      deps.outbox.write({
        id,
        state: "refused",
        at: deps.now().toISOString(),
        reason: intake.reason,
      });
      await this.safeNotify(`Задание Trientes ${id}: refused — ${intake.reason}`);
      deps.log(`[channel] ${id} отклонено: ${intake.reason}`);
      return { id, state: "refused", reason: intake.reason };
    }

    const { header, body } = intake;
    // Ред. 9: owner-yes, спорящий сам с собой, — отказ до запуска, как отказ
    // приёма: в журнал повторов не идёт, исправленный файл пройдёт.
    const checked = checkGrants(header);
    if (!checked.ok) {
      deps.outbox.write({ id, state: "refused", at: deps.now().toISOString(), reason: checked.reason });
      await this.safeNotify(`Задание Trientes ${id}: refused — ${checked.reason}`);
      deps.log(`[channel] ${id} отклонено: ${checked.reason}`);
      return { id, state: "refused", reason: checked.reason };
    }
    const grants = checked.grants;
    const firstLine = body.trim().split("\n")[0] ?? "";

    // Запоминается до запуска: упавший в середине бот не должен давать заданию
    // второй заход.
    deps.seen.remember({
      id: header.id,
      nonce: header.nonce,
      at: deps.now().toISOString(),
      from: header.from,
      state: "accepted",
    });

    // «Принято» владельцу не пишется: одно сообщение на задание — итог
    // (правка канала от 16.12, пункт 3).
    deps.outbox.write({ id, state: "accepted", at: deps.now().toISOString() });

    if (this.cancelled.has(id)) {
      return this.finish(id, "cancelled", "снято владельцем до запуска", undefined, undefined, firstLine);
    }

    deps.outbox.write({ id, state: "queued", at: deps.now().toISOString() });
    return this.run(id, { header, body, grants, firstLine });
  }

  /** Принятое задание: дождаться замка и провести сессию. */
  private async run(id: string, item: Waiting): Promise<TaskResult> {
    const { deps } = this;
    const { header, body, grants, firstLine } = item;

    if (this.cancelled.has(id)) {
      this.waiting.delete(id);
      return this.finish(id, "cancelled", "снято владельцем до запуска", undefined, undefined, firstLine);
    }

    // Сессия владельца важнее: задание ждёт в памяти, файлов в очереди уже нет.
    if (deps.lockIsBusy() || !deps.acquireLock(id)) {
      if (!this.waiting.has(id)) deps.log(`[channel] ${id} ждёт: занято сессией владельца`);
      this.waiting.set(id, item);
      return { id, state: "queued" };
    }
    this.waiting.delete(id);

    this.busyWith = id;
    const startedAt = deps.now().toISOString();
    deps.outbox.write({ id, state: "running", at: startedAt, startedAt });

    let outcome: SessionOutcome;
    try {
      outcome = await deps.runSession({
        header,
        grants,
        prompt: `${preamble(header)}\n\n${body}`,
        timeoutMs: header.timeoutMin * 60_000,
      });
    } catch (error) {
      await this.cleanupPwtask(id);
      this.busyWith = null;
      deps.releaseLock(id);
      const reason = error instanceof Error ? error.message : String(error);
      return this.finish(id, "failed", reason.slice(0, 300), startedAt, undefined, firstLine);
    }

    // Уборка идёт всегда, каким бы ни был исход. Процесс, переживший сессию, —
    // это needs-manual и остановка: собирать и выкладывать после него нельзя.
    const leftover = await this.cleanupPwtask(id);
    this.busyWith = null;
    deps.releaseLock(id);

    if (leftover.length) {
      deps.outbox.writeReport(id, outcome.finalText || "(пусто)");
      return this.finish(
        id,
        "needs-manual",
        `после сессии остались процессы pwtask: ${leftover.join(", ")}`,
        startedAt,
        outcome,
        firstLine,
      );
    }

    deps.outbox.writeReport(id, outcome.finalText || "(пусто)");

    if (outcome.cancelled || this.cancelled.has(id)) {
      return this.finish(id, "cancelled", "прервано владельцем", startedAt, outcome, firstLine);
    }
    if (outcome.timedOut) {
      return this.finish(
        id,
        "timeout",
        `сессия шла дольше ${header.timeoutMin} мин`,
        startedAt,
        outcome,
        firstLine,
      );
    }
    if (outcome.signal) {
      return this.finish(id, "failed", `сессия убита сигналом ${outcome.signal}`, startedAt, outcome, firstLine);
    }
    if (outcome.exitCode < 0) {
      return this.finish(id, "failed", "кода выхода нет — сессия кончилась не сама", startedAt, outcome, firstLine);
    }
    if (outcome.exitCode !== 0) {
      return this.finish(id, "failed", `код выхода ${outcome.exitCode}`, startedAt, outcome, firstLine);
    }

    // Сессия кончилась хорошо — но «хорошо» ещё не значит «на сайте». Дальше
    // идут сбор патчей, чистая сборка и, если право названо, выкладка; любой
    // их отказ — needs-manual, и человек видит, на каком шаге встали.
    if (deps.finishTask) {
      let after: { state: "done" | "needs-manual"; reason?: string };
      try {
        after = await deps.finishTask({ header, grants, sessionText: outcome.finalText });
      } catch (error) {
        after = {
          state: "needs-manual",
          reason: `сборка или выкладка упали: ${error instanceof Error ? error.message : error}`,
        };
      }
      // Ред. 8б: сборка и format-patch — тоже процессы pwtask после сессии.
      // Уборка — после них, а не только после сессии.
      const late = await this.cleanupPwtask(id);
      if (late.length) {
        return this.finish(
          id,
          "needs-manual",
          `после сборки остались процессы pwtask: ${late.join(", ")}`,
          startedAt,
          outcome,
          firstLine,
        );
      }
      if (after.state !== "done") {
        return this.finish(id, "needs-manual", after.reason, startedAt, outcome, firstLine);
      }
    }

    return this.finish(id, "done", undefined, startedAt, outcome, firstLine);
  }

  /** Записать исход, сказать владельцу — одним сообщением — и вернуть его. */
  private finish(
    id: string,
    state: TaskState,
    reason?: string,
    startedAt?: string,
    outcome?: SessionOutcome,
    firstLine?: string,
  ): TaskResult {
    const at = this.deps.now().toISOString();
    this.deps.outbox.write({
      id,
      state,
      at,
      ...(reason ? { reason } : {}),
      ...(startedAt ? { startedAt, endedAt: at } : {}),
      ...(outcome?.claudeSessionId ? { claudeSessionId: outcome.claudeSessionId } : {}),
      ...(outcome ? { exitCode: outcome.exitCode } : {}),
      ...(outcome?.signal ? { signal: outcome.signal } : {}),
    });
    // Ред. 8: одно сообщение на задание, но развёрнутое — статус, коммиты и
    // текст сессии, очищенный от секретов и обрезанный до одного сообщения.
    // Ред. 8б: шапка — всем чатам, развёрнутое — только личным (см. notify).
    const head = taskSummary({ id, state, reason, firstLine });
    const full = taskSummary({
      id,
      state,
      reason,
      firstLine,
      commits: outcome?.commits,
      report: outcome?.finalText,
    });
    void this.safeNotify(head, full === head ? undefined : full);
    this.deps.log(`[channel] ${id} → ${state}${reason ? ` (${reason})` : ""}`);
    return { id, state, ...(reason ? { reason } : {}) };
  }

  /** Убить процессы pwtask и назвать уцелевшие. */
  private async cleanupPwtask(id: string): Promise<string[]> {
    try {
      await this.deps.killPwtask();
    } catch (error) {
      this.deps.log(
        `[channel] ${id}: уборка pwtask не удалась: ${error instanceof Error ? error.message : error}`,
      );
    }
    try {
      return await this.deps.pwtaskProcessesLeft();
    } catch {
      // Не смогли проверить — считаем, что не пусто: это безопасная сторона.
      return ["проверить не удалось"];
    }
  }

  /**
   * Уведомление, которое не умеет мешать работе.
   *
   * Раздел 7: Telegram недоступен — задания идут без уведомлений. Поэтому
   * ошибка отправки только пишется в лог; ни одно состояние от неё не меняется.
   */
  private async safeNotify(text: string, full?: string): Promise<void> {
    try {
      await this.deps.notify(text, full);
    } catch (error) {
      this.deps.log(
        `[channel] уведомление не ушло: ${error instanceof Error ? error.message : error}`,
      );
    }
  }
}
