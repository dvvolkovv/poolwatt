// Закрыть или открыть учётную запись.
//
// Пункт 6 дополнения к поручению PLWT от 2026-12-16: блокировка должна
// действовать сразу, а не через тридцать суток. Поэтому она идёт через
// `blockUser`/`unblockUser` — они поднимают версию выданных токенов, и
// колбэк `jwt` отказывает такому сеансу на следующем же запросе.
//
//   npx tsx scripts/block-account.ts <ник> "причина"
//   npx tsx scripts/block-account.ts <ник> --unblock

import { PrismaClient } from "@prisma/client";
import { blockUser, unblockUser } from "../src/lib/account-state/account-state";

const prisma = new PrismaClient();
const username = process.argv[2];
const unblock = process.argv.includes("--unblock");
const reason = process.argv.slice(3).filter((a) => !a.startsWith("--")).join(" ");

if (!username || (!unblock && !reason)) {
  console.error('usage: block-account <ник> "причина" | block-account <ник> --unblock');
  process.exit(1);
}

(async () => {
  const user = await prisma.user.findUnique({ where: { username }, select: { id: true } });
  if (!user) {
    console.error(`нет такой учётки: ${username}`);
    process.exitCode = 1;
    return;
  }
  if (unblock) {
    await unblockUser(user.id);
    console.log(`${username}: открыта, прежние токены погашены`);
    return;
  }
  await blockUser(user.id, reason);
  console.log(`${username}: закрыта («${reason}»), выданные токены погашены`);
})().finally(() => prisma.$disconnect());
