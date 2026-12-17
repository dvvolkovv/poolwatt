// Вынос обработанного задания из `inbox/tasks/` — правка канала от 16.12
// (проба 20261216T1037Z-dc034f), пункт 2.
//
// Пара файлов, оставшаяся в очереди после конечного состояния, разбиралась на
// каждом обходе заново: журнал повторов честно отказывал, и владелец получал
// по сообщению раз в тридцать секунд. Поэтому всё, что канал уже решил, — и
// принятое, и отклонённое — уходит из очереди в `inbox/tasks-done/<id>/`.
// Переносом, а не удалением: файл задания — это след того, что нам поручили.

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { TASK_ID_RE } from "./header";
import { taskPaths } from "./intake";

/**
 * Идентификатор, который можно поставить в путь: буква или цифра первой, потом
 * буквы, цифры и дефис, не длиннее 64. Ни «.», ни «/», ни ведущего «-» — иначе
 * `mv` унёс бы файл не туда, а `test` и `md5sum` прочли бы id как ключ. С ред. 9
 * правило одно — в header.ts, им же проверяется шапка.
 */
export { TASK_ID_RE };

export function doneDirFor(root: string, id: string): string {
  return join(root, "inbox", "tasks-done", id);
}

/**
 * Вынести пару `<id>.task.md` и `.sig` в `inbox/tasks-done/<id>/`.
 *
 * Только для id по `TASK_ID_RE`; иначе ничего не переносится и возвращается
 * `false`. Уже лежащий там файл не затирается: новый получает суффикс времени.
 */
export function archiveTask(root: string, tasksDir: string, id: string, now = Date.now()): boolean {
  if (!TASK_ID_RE.test(id)) return false;
  const dir = doneDirFor(root, id);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const { task, sig } = taskPaths(tasksDir, id);
  for (const from of [task, sig]) {
    if (!existsSync(from)) continue;
    let to = join(dir, basename(from));
    if (existsSync(to)) to = `${to}.${now}`;
    renameSync(from, to);
  }
  return true;
}

/**
 * Файлы в очереди с именем не по `TASK_ID_RE`.
 *
 * Их не переносят никуда — имя в путь не ставится — и о каждом говорят один раз
 * за всё время: помнится sha256 имени, а не само имя, в
 * `var/task-channel/invalid-names.json`, и память переживает перезапуск.
 */
export class InvalidNames {
  constructor(private readonly path: string) {}

  static pathFor(root: string): string {
    return join(root, "var", "task-channel", "invalid-names.json");
  }

  private load(): Set<string> {
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.path, "utf8"));
      return new Set(Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string") : []);
    } catch {
      return new Set();
    }
  }

  /** `true`, если имя встречено впервые: о нём сказать — один раз. */
  firstTime(name: string): boolean {
    const hash = createHash("sha256").update(name, "utf8").digest("hex");
    const known = this.load();
    if (known.has(hash)) return false;
    known.add(hash);
    mkdirSync(dirname(this.path), { recursive: true, mode: 0o700 });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify([...known]), { mode: 0o600 });
    renameSync(tmp, this.path);
    return true;
  }
}
