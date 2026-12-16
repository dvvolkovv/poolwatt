// Перезапуск poolwatt-bot — ред. 7 §8.
//
// Правило владельца от 2026-12-16: бот перезапускается только по его слову в
// Telegram — никогда из задания канала Trientes и никогда «сам по ходу
// работы» сессии claude. Повод: 16.12 в 08:49:49 бот перезапустили из сессии
// claude, и ни в одном журнале не осталось, кто и зачем.
//
// Поэтому перезапуск идёт одним путём, `scripts/restart-bot.ts`, и каждый
// оставляет строку `bot.restarted` в AuditLog: кто дал слово, почему, от
// какого пользователя ОС. Строка пишется ДО `pm2 restart`, а не после: иначе
// перезапуск, убивший собственный скрипт, остался бы без следа.

import type { AccessEntry } from "@/lib/audit/access-audit";

export const BOT_PROCESS = "poolwatt-bot";

/** Пользователь ОС сессии задания канала (`src/lib/task-channel/pwtask.ts`). */
const CHANNEL_OS_USER = "pwtask";
/** pm2 с процессами сайта живёт у dv: от другого пользователя перезапускать нечего. */
const PM2_OS_USER = "dv";

export type BotRestartRequest = {
  /** Кто дал слово: «владелец в Telegram, сообщение …». */
  by?: string;
  /** Почему. */
  why?: string;
  osUser: string;
};

/** Причина отказа или null, если перезапуск можно делать. */
export function botRestartRefusal(req: BotRestartRequest): string | null {
  if (req.osUser === CHANNEL_OS_USER) {
    return "задание канала бота не перезапускает — только владелец словом в Telegram";
  }
  if (req.osUser !== PM2_OS_USER) return `pm2 сайта живёт у ${PM2_OS_USER}, а не у ${req.osUser}`;
  if (!req.by?.trim()) return "нужно --by: кто дал слово на перезапуск";
  if (!req.why?.trim()) return "нужно --why: почему";
  return null;
}

export function botRestartEntry(req: BotRestartRequest): AccessEntry {
  return {
    by: { actor: `script:restart-bot@${req.osUser}`, ip: null },
    action: "bot.restarted",
    entity: "Process",
    entityId: BOT_PROCESS,
    details: { by: req.by!.trim().slice(0, 200), why: req.why!.trim().slice(0, 500) },
  };
}

/** `--by "…" --why "…"` из argv. */
export function parseBotRestartArgs(argv: string[]): { by?: string; why?: string } {
  const value = (flag: string) => {
    const i = argv.indexOf(flag);
    return i >= 0 && i + 1 < argv.length && !argv[i + 1].startsWith("--") ? argv[i + 1] : undefined;
  };
  return { by: value("--by"), why: value("--why") };
}
