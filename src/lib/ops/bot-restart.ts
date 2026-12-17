// Перезапуск poolwatt-bot — ред. 7 §8.
//
// Правило владельца (16.12, уточнено 17.12): бот перезапускается только после
// ревью кода и только этим путём — никогда из задания канала Trientes и
// никогда «сам по ходу работы» сессии claude. Повод: 16.12 в 08:49:49 бот
// перезапустили из сессии claude, и ни в одном журнале не осталось, кто и зачем.
//
// Поэтому перезапуск идёт одним путём, `scripts/restart-bot.ts`, и каждый
// оставляет в AuditLog две строки (ревью 7b, Б12): `bot.restart.requested` ДО
// `pm2 restart` — кто дал слово, почему, сколько рестартов было у pm2, — и
// `bot.restarted` после — удался ли и сколько рестартов стало. Первая — на
// случай, когда перезапуск убьёт сам скрипт и второй строки не будет. А бот при
// старте сверяет счётчик pm2 с журналом: рестарт без строки — сбой или чужие
// руки, и об этом сразу узнаёт владелец (`restartWithoutRecord`).

import type { AccessEntry } from "@/lib/audit/access-audit";

export const BOT_PROCESS = "poolwatt-bot";

/** Пользователь ОС сессии задания канала (`src/lib/task-channel/pwtask.ts`). */
const CHANNEL_OS_USER = "pwtask";
/** pm2 с процессами сайта живёт у dv: от другого пользователя перезапускать нечего. */
const PM2_OS_USER = "dv";

export type BotRestartRequest = {
  /** Кто перезапускает. */
  by?: string;
  /** Основание: чьё ревью и какой коммит. */
  why?: string;
  osUser: string;
};

/** Причина отказа или null, если перезапуск можно делать. */
export function botRestartRefusal(req: BotRestartRequest): string | null {
  if (req.osUser === CHANNEL_OS_USER) {
    return "задание канала бота не перезапускает никогда — только после ревью кода, этим скриптом от dv";
  }
  if (req.osUser !== PM2_OS_USER) return `pm2 сайта живёт у ${PM2_OS_USER}, а не у ${req.osUser}`;
  if (!req.by?.trim()) return "нужно --by: кто перезапускает";
  if (!req.why?.trim()) return "нужно --why: основание — чьё ревью и какой коммит";
  return null;
}

export type BotRestartStage =
  | { action: "bot.restart.requested"; pm2RestartsBefore: number | null }
  | { action: "bot.restarted"; ok: boolean; pm2Restarts: number | null };

export function botRestartEntry(
  req: BotRestartRequest,
  stage: BotRestartStage = { action: "bot.restarted", ok: true, pm2Restarts: null },
): AccessEntry {
  const { action, ...counts } = stage;
  return {
    by: { actor: `script:restart-bot@${req.osUser}`, ip: null },
    action,
    entity: "Process",
    entityId: BOT_PROCESS,
    details: { by: req.by!.trim().slice(0, 200), why: req.why!.trim().slice(0, 500), ...counts },
  };
}

/** Счётчик рестартов процесса из `pm2 jlist`; что угодно не то — null. Окружение процессов не читается. */
export function pm2RestartsFrom(jlist: string, name: string = BOT_PROCESS): number | null {
  try {
    const list = JSON.parse(jlist) as Array<{ name?: unknown; pm2_env?: { restart_time?: unknown } }>;
    const app = Array.isArray(list) ? list.find((a) => a?.name === name) : undefined;
    const n = app?.pm2_env?.restart_time;
    return typeof n === "number" && Number.isInteger(n) && n >= 0 ? n : null;
  } catch {
    return null;
  }
}

export type LastRestartRecord = {
  action: string;
  details: { pm2RestartsBefore?: unknown; pm2Restarts?: unknown } | null;
} | null;

export type RestartAlarm = {
  /** «no-rows» — строк ещё нет вовсе: сказать один раз, а не на каждом старте. */
  kind: "no-rows" | "more" | "less";
  text: string;
};

/**
 * Сверка при старте бота: сколько рестартов у pm2 и сколько их должно быть по
 * журналу. Возвращает тревогу владельцу или null, если сошлось.
 */
export function restartWithoutRecord(pm2Restarts: number | null, last: LastRestartRecord): RestartAlarm | null {
  if (pm2Restarts === null) return null; // pm2 не ответил — сверять не с чем, это не тревога
  if (!last) {
    return {
      kind: "no-rows",
      text: `${BOT_PROCESS} запущен, а строк bot.restart.* в журнале нет: рестартов у pm2 ${pm2Restarts}. Сверка начнётся после первого перезапуска скриптом restart-bot; до тех пор об этом — один раз.`,
    };
  }
  const d = last.details ?? {};
  const expected =
    last.action === "bot.restarted" && typeof d.pm2Restarts === "number"
      ? d.pm2Restarts
      : last.action === "bot.restart.requested" && typeof d.pm2RestartsBefore === "number"
        ? d.pm2RestartsBefore + 1
        : null;
  if (expected === null) return null;
  if (pm2Restarts === expected) return null;
  if (pm2Restarts > expected) {
    return {
      kind: "more",
      text: `${BOT_PROCESS} перезапущен без строки журнала: рестартов у pm2 ${pm2Restarts}, по журналу ${expected} — сбой или чужой перезапуск.`,
    };
  }
  return {
    kind: "less",
    text: `${BOT_PROCESS}: у pm2 рестартов ${pm2Restarts} — меньше, чем по журналу (${expected}): счётчик pm2 сброшен или процесс заведён заново.`,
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
