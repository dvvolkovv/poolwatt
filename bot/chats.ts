import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

// Чаты, в которых с ботом говорили. Нужны для доставки файлов отчёта:
// `BOT_ALLOWED_USER_IDS` — это номера людей, а разговор может идти в группе,
// и тогда Телеграм на номер человека отвечает «chat not found» (найдено
// 2026-12-09, когда владелец не получил mp3 полного отчёта). Список живёт
// файлом, а не в памяти: он должен переживать `pm2 restart poolwatt-bot`.

export const CHATS_FILE = "var/telegram-chats.json";

interface ChatRecord {
  id: number;
  kind: string;
  lastSeen: number;
}

function read(file: string): ChatRecord[] {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (r): r is ChatRecord => typeof r?.id === "number" && typeof r?.lastSeen === "number",
    );
  } catch {
    // Нет файла или он испорчен — память просто пуста. Валить бота из-за
    // этого нельзя: он отвечает людям, а не хранит архив.
    return [];
  }
}

/** Запомнить чат; повторный разговор только обновляет время. */
export function rememberChat(id: number, kind: string, file: string = CHATS_FILE): void {
  const rest = read(file).filter((r) => r.id !== id);
  const next = [{ id, kind, lastSeen: Date.now() }, ...rest];
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify(next, null, 2));
  } catch (err) {
    console.error("[bot] не смог запомнить чат:", err instanceof Error ? err.message : err);
  }
}

/** Номера чатов, свежий первым. */
export function knownChats(file: string = CHATS_FILE): number[] {
  return read(file)
    .sort((a, b) => b.lastSeen - a.lastSeen)
    .map((r) => r.id);
}
