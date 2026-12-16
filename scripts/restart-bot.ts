// Перезапустить poolwatt-bot — ред. 7 §8. Единственный путь, и только по слову
// владельца в Telegram. Правило и его повод — `src/lib/ops/bot-restart.ts`.
//
//   npx tsx scripts/restart-bot.ts --by "владелец в Telegram, 16.12 15:02" --why "новый тайм-аут прогона"
//
// Сначала строка `bot.restarted` в AuditLog, потом `pm2 restart`.

import { execFileSync } from "node:child_process";
import { userInfo } from "node:os";
import { prisma } from "../src/lib/prisma";
import { writeAccessAudit } from "../src/lib/audit/access-audit";
import {
  BOT_PROCESS,
  botRestartEntry,
  botRestartRefusal,
  parseBotRestartArgs,
} from "../src/lib/ops/bot-restart";

(async () => {
  const request = { ...parseBotRestartArgs(process.argv.slice(2)), osUser: userInfo().username };
  const refusal = botRestartRefusal(request);
  if (refusal) {
    console.error(`не перезапускаю: ${refusal}`);
    process.exitCode = 1;
    return;
  }
  await writeAccessAudit(prisma, botRestartEntry(request));
  execFileSync("pm2", ["restart", BOT_PROCESS], { stdio: "inherit" });
  console.log(`${BOT_PROCESS}: перезапущен, строка bot.restarted в журнале`);
})()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
