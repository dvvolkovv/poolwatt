// Перезапустить poolwatt-bot — ред. 7 §8. Единственный путь, и только после
// ревью кода; из задания канала — никогда. Правило и его повод —
// `src/lib/ops/bot-restart.ts`.
//
//   ./node_modules/.bin/tsx scripts/restart-bot.ts --by "dex-16 по строке dex-03 17.12 06:10" --why "ред. 9 канала, ревью dex-53 «годится», коммит abc1234"
//
// Сначала строка `bot.restart.requested` в AuditLog, потом `pm2 restart`, потом
// `bot.restarted` — удался ли и сколько стало рестартов (ревью 7b, Б12).

import "./load-env"; // .env.local до клиента базы: tsx его сам не грузит (17.12)
import { execFileSync } from "node:child_process";
import { userInfo } from "node:os";
import { prisma } from "../src/lib/prisma";
import { writeAccessAudit } from "../src/lib/audit/access-audit";
import {
  BOT_PROCESS,
  botRestartEntry,
  botRestartRefusal,
  parseBotRestartArgs,
  pm2RestartsFrom,
} from "../src/lib/ops/bot-restart";

/** Сколько рестартов у бота по pm2; jlist читается в процессе и никуда не печатается. */
function pm2Restarts(): number | null {
  try {
    return pm2RestartsFrom(execFileSync("pm2", ["jlist"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 }));
  } catch {
    return null;
  }
}

(async () => {
  const request = { ...parseBotRestartArgs(process.argv.slice(2)), osUser: userInfo().username };
  const refusal = botRestartRefusal(request);
  if (refusal) {
    console.error(`не перезапускаю: ${refusal}`);
    process.exitCode = 1;
    return;
  }
  await writeAccessAudit(
    prisma,
    botRestartEntry(request, { action: "bot.restart.requested", pm2RestartsBefore: pm2Restarts() }),
  );
  let ok = true;
  try {
    execFileSync("pm2", ["restart", BOT_PROCESS], { stdio: "inherit" });
  } catch {
    ok = false;
  }
  await writeAccessAudit(prisma, botRestartEntry(request, { action: "bot.restarted", ok, pm2Restarts: pm2Restarts() }));
  if (!ok) {
    console.error(`${BOT_PROCESS}: pm2 restart не удался, строка bot.restarted (ok: false) в журнале`);
    process.exitCode = 1;
    return;
  }
  console.log(`${BOT_PROCESS}: перезапущен, строки bot.restart.requested и bot.restarted в журнале`);
})()
  .catch((e: unknown) => {
    // В лог — имя и код, без текста: в тексте ошибки Prisma бывают аргументы (ревью 7b, Б10).
    const err = e as { name?: unknown; code?: unknown } | null;
    console.error("restart-bot: сбой", {
      name: typeof err?.name === "string" ? err.name : typeof e,
      code: typeof err?.code === "string" || typeof err?.code === "number" ? String(err.code) : null,
    });
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
