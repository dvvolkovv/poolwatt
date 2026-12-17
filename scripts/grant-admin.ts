// Выдать или снять право администратора.
//
// Идёт через `setUserRole`, а не правит роль напрямую: смена роли поднимает
// версию выданных токенов, иначе понижённый в правах ещё до тридцати суток
// ходил бы администратором со старым сеансом (пункт 6 дополнения к поручению
// PLWT от 2026-12-16).
//
// ред. 7 §2, §3 — у скрипта нет сеанса, поэтому он подписывается как
// «script:grant-admin@<пользователь ОС>» и пишет две строки: `user.role.changed`
// в общий журнал прав (это делает `setUserRole`) и строку журнала действий
// администраторов. Без них на вопрос «кто выдал права» ответить было нечем.
//
//   ./node_modules/.bin/tsx scripts/grant-admin.ts <ник>           # выдать ADMIN
//   ./node_modules/.bin/tsx scripts/grant-admin.ts <ник> --revoke  # вернуть USER

import "./load-env"; // .env.local до клиента базы: tsx его сам не грузит (17.12)
import { PrismaClient } from "@prisma/client";
import { setUserRole } from "../src/lib/account-state/account-state";
import { actorLabel, recordAdminAction, scriptActor } from "../src/lib/audit/admin-log";

const prisma = new PrismaClient();
const username = process.argv[2];
const role = process.argv.includes("--revoke") ? "USER" : "ADMIN";

if (!username) {
  console.error("usage: grant-admin <username> [--revoke]");
  process.exit(1);
}

(async () => {
  const user = await prisma.user.findUnique({
    where: { username },
    select: { id: true, username: true, role: true },
  });
  if (!user) {
    console.error(`нет такой учётки: ${username}`);
    process.exitCode = 1;
    return;
  }
  const actor = scriptActor("grant-admin");
  // Строка журнала администраторов — в той же транзакции, что и смена роли
  // (ревью 7b, Б3): упала запись — роль не сменилась.
  const changed = await setUserRole(user.id, role, { actor: actorLabel(actor), ip: null }, (tx, change) =>
    recordAdminAction({ actor, action: "user.role.changed", targetType: "User", targetId: user.id, ...change }, tx),
  );
  if (!changed) {
    console.log(`${username}: роль уже ${role}, ничего не менялось`);
    return;
  }
  console.log(`${username}: роль ${role}, выданные токены погашены`);
})().finally(() => prisma.$disconnect());
