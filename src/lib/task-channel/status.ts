// Состояние задания и отчёт — раздел 7 дополнения (ред. 6) от 2026-12-16.
//
// `outbox/` — единственное, что команда Trientes забирает обратно по ssh.
// Поэтому два свойства важнее удобства: файл всегда целый (пишется через
// временный и `mv` — половина JSON хуже отсутствия файла) и состояние меняется
// только по разрешённому переходу. Второе не придирчивость: «done» после
// «refused» значило бы, что отказавшее задание отчиталось об успехе.

import { chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export type TaskState =
  | "accepted"
  | "queued"
  | "running"
  | "done"
  | "refused"
  | "timeout"
  | "failed"
  | "cancelled"
  | "needs-manual";

export type TaskStatus = {
  id: string;
  state: TaskState;
  at: string;
  reason?: string;
  claudeSessionId?: string;
  exitCode?: number;
  /** Сигнал, которым кончилась сессия, — если кончилась не сама (ред. 8). */
  signal?: string;
  startedAt?: string;
  endedAt?: string;
};

/** Состояния, из которых больше никуда. */
const FINAL: TaskState[] = ["done", "refused", "timeout", "failed", "cancelled", "needs-manual"];

/** Куда можно из каждого состояния. */
const NEXT: Record<TaskState, TaskState[]> = {
  accepted: ["queued", "refused", "cancelled"],
  queued: ["running", "refused", "cancelled"],
  running: ["done", "timeout", "failed", "cancelled", "needs-manual"],
  done: [],
  refused: [],
  timeout: [],
  failed: [],
  cancelled: [],
  "needs-manual": [],
};

export function isFinal(state: TaskState): boolean {
  return FINAL.includes(state);
}

/** Разрешён ли переход. `null` вместо `from` — первое состояние задания. */
export function canTransition(from: TaskState | null, to: TaskState): boolean {
  // Задание начинается с «принято» или сразу с «отказано»: отказ бывает до
  // того, как задание вообще стало заданием.
  if (from === null) return to === "accepted" || to === "refused";
  return NEXT[from].includes(to);
}

export function outboxPaths(root: string, id: string): { status: string; report: string } {
  const dir = join(root, "outbox");
  return { status: join(dir, `${id}.status.json`), report: join(dir, `${id}.md`) };
}

/** Запись через временный файл и `mv`: читатель видит либо старое, либо новое. */
function writeAtomic(path: string, body: string): void {
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, body, { mode: 0o600 });
  chmodSync(tmp, 0o600);
  renameSync(tmp, path);
}

export class TaskOutbox {
  private state = new Map<string, TaskState>();

  constructor(private readonly root: string) {}

  current(id: string): TaskState | null {
    return this.state.get(id) ?? null;
  }

  /**
   * Записать состояние. Возвращает `false`, если переход запрещён, — и тогда
   * ничего не пишется: врать в `outbox/` хуже, чем не ответить.
   */
  write(status: TaskStatus): boolean {
    if (!canTransition(this.current(status.id), status.state)) return false;
    mkdirSync(join(this.root, "outbox"), { recursive: true, mode: 0o700 });
    const { status: path } = outboxPaths(this.root, status.id);
    writeAtomic(path, `${JSON.stringify(status, null, 2)}\n`);
    this.state.set(status.id, status.state);
    return true;
  }

  /** Итоговый текст сессии. Пишется один раз, в конце, рядом со статусом. */
  writeReport(id: string, body: string): void {
    mkdirSync(join(this.root, "outbox"), { recursive: true, mode: 0o700 });
    writeAtomic(outboxPaths(this.root, id).report, body.endsWith("\n") ? body : `${body}\n`);
  }
}
