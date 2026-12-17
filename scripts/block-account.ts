// Закрыть или открыть учётную запись.
//
// Пункт 6 дополнения к поручению PLWT от 2026-12-16: блокировка должна
// действовать сразу, а не через тридцать суток. Поэтому она идёт через
// `blockUser`/`unblockUser` — они поднимают версию выданных токенов, и
// колбэк `jwt` отказывает такому сеансу на следующем же запросе.
//
// ред. 7 §2, §3 — подпись «script:block-account@<пользователь ОС>»: строка
// `user.blocked`/`user.unblocked` в журнале прав и строка журнала действий
// администраторов.
//
//   ./node_modules/.bin/tsx scripts/block-account.ts <ник> "причина"
//   ./node_modules/.bin/tsx scripts/block-account.ts <ник> --unblock

import "./load-env"; // .env.local до клиента базы: tsx его сам не грузит (17.12)
import { PrismaClient } from "@prisma/client";
import { blockUser, unblockUser } from "../src/lib/account-state/account-state";
import { actorLabel, recordAdminAction, scriptActor } from "../src/lib/audit/admin-log";

const prisma = new PrismaClient();
const username = process.argv[2];
const unblock = process.argv.includes("--unblock");
const reason = process.argv.slice(3).filter((a) => !a.startsWith("--")).join(" ");

if (!username || (!unblock && !reason)) {
  console.error('usage: block-account <ник> "причина" | block-account <ник> --unblock');
  process.exit(1);
}

(async () => {
  const user = await prisma.user.findUnique({
    where: { username },
    select: { id: true, username: true, blockedAt: true, blockedReason: true },
  });
  if (!user) {
    console.error(`нет такой учётки: ${username}`);
    process.exitCode = 1;
    return;
  }
  const actor = scriptActor("block-account");
  const by = { actor: actorLabel(actor), ip: null };
  // Строка журнала администраторов — в той же транзакции, что и изменение, и
  // «до»/«после» — из базы (ревью 7b, Б3 и Б15).
  if (unblock) {
    await unblockUser(user.id, by, (tx, change) =>
      recordAdminAction(
        { actor, action: "user.unblocked", targetType: "User", targetId: user.id, ...change },
        tx,
      ),
    );
    console.log(`${username}: открыта, прежние токены погашены`);
    return;
  }
  await blockUser(user.id, reason, by, (tx, change) =>
    recordAdminAction(
      { actor, action: "user.blocked", targetType: "User", targetId: user.id, ...change, details: { reason } },
      tx,
    ),
  );
  console.log(`${username}: закрыта («${reason}»), выданные токены погашены`);
})().finally(() => prisma.$disconnect());
