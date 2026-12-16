// Выдать или снять право администратора.
//
// Идёт через `setUserRole`, а не правит роль напрямую: смена роли поднимает
// версию выданных токенов, иначе понижённый в правах ещё до тридцати суток
// ходил бы администратором со старым сеансом (пункт 6 дополнения к поручению
// PLWT от 2026-12-16).
//
//   npx tsx scripts/grant-admin.ts <ник>           # выдать ADMIN
//   npx tsx scripts/grant-admin.ts <ник> --revoke  # вернуть USER

import { PrismaClient } from "@prisma/client";
import { setUserRole } from "../src/lib/account-state/account-state";

const prisma = new PrismaClient();
const username = process.argv[2];
const role = process.argv.includes("--revoke") ? "USER" : "ADMIN";

if (!username) {
  console.error("usage: grant-admin <username> [--revoke]");
  process.exit(1);
}

(async () => {
  const user = await prisma.user.findUnique({ where: { username }, select: { id: true } });
  if (!user) {
    console.error(`нет такой учётки: ${username}`);
    process.exitCode = 1;
    return;
  }
  await setUserRole(user.id, role);
  console.log(`${username}: роль ${role}, выданные токены погашены`);
})().finally(() => prisma.$disconnect());
