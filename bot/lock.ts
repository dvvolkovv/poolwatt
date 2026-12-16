// Общий замок на запуск claude — раздел 3 дополнения (ред. 6) от 2026-12-16.
//
// До канала замок был «на пользователя»: каждый свой человек в Telegram мог
// вести свою сессию. С появлением заданий этого мало. Две сессии claude в одном
// рабочем каталоге — это две руки в одном дереве git: одна делает `am`, вторая
// в это время коммитит, и разобрать потом, кто что сломал, нельзя.
//
// Поэтому замок один на весь процесс. Кто его держит — видно, и это важно:
// владельцу надо сказать не «занято», а «занят заданием такое-то, прервать
// можно так».

export type LockHolder =
  | { kind: "owner"; userId: number }
  | { kind: "task"; taskId: string };

export class ClaudeLock {
  private holder: LockHolder | null = null;

  /** Кто держит замок сейчас. `null` — свободен. */
  current(): LockHolder | null {
    return this.holder;
  }

  isBusy(): boolean {
    return this.holder !== null;
  }

  /** `true` — замок взят. `false` — занят кем-то другим, ждите. */
  acquire(holder: LockHolder): boolean {
    if (this.holder) return false;
    this.holder = holder;
    return true;
  }

  /**
   * Отпустить. Отпускает только тот, кто держал: иначе задание, закончившись,
   * открывало бы дверь сессии владельца, начавшейся следом.
   */
  release(holder: LockHolder): void {
    if (!this.holder) return;
    if (!sameHolder(this.holder, holder)) return;
    this.holder = null;
  }

  /** Что сказать владельцу, который пишет в занятый момент. */
  busyMessage(): string | null {
    if (!this.holder) return null;
    if (this.holder.kind === "task") {
      return `Занят заданием ${this.holder.taskId}; /cancel_task ${this.holder.taskId} — прервать.`;
    }
    return "Текущая задача ещё идёт — /cancel или подожди.";
  }
}

function sameHolder(a: LockHolder, b: LockHolder): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "owner" && b.kind === "owner") return a.userId === b.userId;
  if (a.kind === "task" && b.kind === "task") return a.taskId === b.taskId;
  return false;
}
