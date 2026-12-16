// Выключатель канала — раздел 7 дополнения (ред. 6) от 2026-12-16.
//
// `/channel off` должен переживать перезапуск бота: иначе владелец выключил
// канал, `pm2 restart` поднял процесс, и канал снова принимает задания — ровно
// в тот момент, когда его попросили этого не делать.
//
// Поэтому состояние лежит файлом в `var/task-channel/`, рядом с журналом
// повторов, а не в памяти процесса.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export class ChannelSwitch {
  constructor(private readonly path: string) {}

  static pathFor(root: string): string {
    return join(root, "var", "task-channel", "enabled");
  }

  /** Канал включён, пока явно не выключен: по умолчанию он работает. */
  isEnabled(): boolean {
    if (!existsSync(this.path)) return true;
    return readFileSync(this.path, "utf8").trim() !== "off";
  }

  set(enabled: boolean): void {
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, enabled ? "on\n" : "off\n", { mode: 0o600 });
    renameSync(tmp, this.path);
  }
}
