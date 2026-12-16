// Журнал уже виденных заданий — раздел 2 дополнения (ред. 6) от 2026-12-16.
//
// Подпись доказывает, кто написал задание, и ничего не говорит о том, сколько
// раз его исполнять. Подписанный файл, положенный в каталог второй раз, — это
// то же самое задание с той же подписью, и без журнала оно пошло бы в работу
// снова. Поэтому помнятся два поля: `id` и `nonce`. Повтор любого из них —
// отказ.
//
// Журнал — строки JSON в `var/task-channel/seen.jsonl`. Не база: переживать
// надо перезапуск бота, а не отказ диска, и читать его должен человек глазами.

import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export type SeenEntry = {
  id: string;
  nonce: string;
  at: string;
  from: string;
  /** Чем кончилось — для человека, который однажды будет это читать. */
  state: string;
};

export class SeenJournal {
  private ids = new Set<string>();
  private nonces = new Set<string>();

  constructor(private readonly path: string) {
    this.load();
  }

  /** Путь журнала по корню проекта — одно место, где это имя написано. */
  static pathFor(root: string): string {
    return join(root, "var", "task-channel", "seen.jsonl");
  }

  private load(): void {
    if (!existsSync(this.path)) return;
    for (const line of readFileSync(this.path, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        const entry = JSON.parse(line) as SeenEntry;
        if (entry.id) this.ids.add(entry.id);
        if (entry.nonce) this.nonces.add(entry.nonce);
      } catch {
        // Битая строка не повод терять весь журнал: остальные помним.
      }
    }
  }

  /** `null` — не видели. Иначе — чем именно уже занято. */
  seenAs(id: string, nonce: string): "id" | "nonce" | null {
    if (this.ids.has(id)) return "id";
    if (this.nonces.has(nonce)) return "nonce";
    return null;
  }

  /**
   * Запомнить. Пишется сразу, до запуска задания: упавший в середине бот не
   * должен давать заданию второй заход.
   */
  remember(entry: SeenEntry): void {
    mkdirSync(dirname(this.path), { recursive: true });
    if (!existsSync(this.path)) {
      // Через временный файл и mv — так же, как outbox: половина строки в
      // журнале хуже, чем её отсутствие.
      const tmp = `${this.path}.tmp`;
      writeFileSync(tmp, "", { mode: 0o600 });
      renameSync(tmp, this.path);
    }
    appendFileSync(this.path, `${JSON.stringify(entry)}\n`);
    this.ids.add(entry.id);
    this.nonces.add(entry.nonce);
  }
}
