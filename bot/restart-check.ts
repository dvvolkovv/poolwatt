// Сверка рестартов бота при старте — ревью 7b (dex-53, 16.12), Б12.
//
// Перезапуск бота — только словом владельца, через scripts/restart-bot.ts, и
// каждый оставляет в AuditLog строки bot.restart.requested и bot.restarted со
// счётчиком рестартов pm2. Здесь, при старте, бот сравнивает свой счётчик с
// последней такой строкой. Не сошлось — рестарт без строки журнала: сбой (pm2
// поднял упавший процесс) или чужие руки, и владелец узнаёт об этом сразу.
//
// Сверка ничего не пишет в базу и ничего не перезапускает. pm2 или база
// недоступны — строка в лог, и бот работает дальше. «Строк ещё нет» говорится
// один раз (dex-53 16:43): отметка — файл в var/restart-check/ корня бота.

import { execFile } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { PrismaClient } from "@prisma/client";
import { BOT_PROCESS, pm2RestartsFrom, restartWithoutRecord } from "../src/lib/ops/bot-restart";

const execFileAsync = promisify(execFile);

/** Отметка «о пустом журнале уже сказано». Каталог var/ — вне git. */
export function noRowsMarker(root: string): string {
  return join(root, "var", "restart-check", "no-rows-told");
}

export async function checkRestartRecord(
  root: string,
  notify: (text: string) => Promise<void>,
  log: (line: string) => void = console.log,
): Promise<void> {
  let restarts: number | null;
  try {
    // jlist несёт окружение всех процессов pm2 — читается здесь и не печатается.
    const { stdout } = await execFileAsync("pm2", ["jlist"], { maxBuffer: 64 * 1024 * 1024, timeout: 30_000 });
    restarts = pm2RestartsFrom(stdout);
  } catch {
    restarts = null;
  }
  if (restarts === null) {
    log("[restart-check] pm2 jlist не ответил — сверки нет");
    return;
  }

  const prisma = new PrismaClient();
  try {
    const last = await prisma.auditLog.findFirst({
      where: { entity: "Process", entityId: BOT_PROCESS, action: { in: ["bot.restart.requested", "bot.restarted"] } },
      orderBy: { at: "desc" },
      select: { action: true, after: true },
    });
    const alarm = restartWithoutRecord(
      restarts,
      last ? { action: last.action, details: (last.after ?? null) as Record<string, unknown> | null } : null,
    );
    if (!alarm) {
      log(`[restart-check] рестартов у pm2 ${restarts} — сходится с журналом`);
    } else if (alarm.kind === "no-rows") {
      const marker = noRowsMarker(root);
      if (existsSync(marker)) {
        log("[restart-check] строк bot.restart.* нет — владельцу уже сказано");
      } else {
        await notify(alarm.text);
        mkdirSync(join(root, "var", "restart-check"), { recursive: true, mode: 0o700 });
        writeFileSync(marker, `${new Date().toISOString()}\n`, { mode: 0o600 });
      }
    } else {
      await notify(alarm.text);
    }
  } catch (error) {
    const name = (error as { name?: unknown } | null)?.name;
    log(`[restart-check] журнал не прочитан (${typeof name === "string" ? name : typeof error})`);
  } finally {
    await prisma.$disconnect().catch(() => {});
  }
}
