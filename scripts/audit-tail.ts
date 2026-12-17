// Последние N строк журналов — ред. 7 §4, для команды Trientes.
//
// Входы (`LoginEvent`), действия администраторов (`AdminAuditLog`) и строки
// прав из `AuditLog` (виды ред. 7 §3), слитые по времени. Логины — тремя
// знаками, адреса — маской /24, «до» и «после» не печатаются: этот вывод
// уходит за пределы сайта. Только чтение.
//
//   ./node_modules/.bin/tsx scripts/audit-tail.ts            # последние 50
//   ./node_modules/.bin/tsx scripts/audit-tail.ts 200

import "./load-env"; // .env.local до клиента базы: tsx его сам не грузит (17.12)
import { PrismaClient } from "@prisma/client";
import { ACCESS_ACTIONS } from "../src/lib/audit/access-audit";
import { formatActionLine, formatLoginLine } from "../src/lib/audit/tail-format";

const prisma = new PrismaClient();
const n = Math.min(Math.max(Number(process.argv[2]) || 50, 1), 1000);

(async () => {
  const [logins, admin, access] = await Promise.all([
    prisma.loginEvent.findMany({
      orderBy: { at: "desc" },
      take: n,
      // Ник — снимок в самой строке: связи с User у журнала входов нет (ревью 7b, Б6).
      select: { at: true, username: true, login: true, method: true, outcome: true, ip: true },
    }),
    prisma.adminAuditLog.findMany({
      orderBy: { createdAt: "desc" },
      take: n,
      select: { createdAt: true, actorLabel: true, action: true, targetType: true, ip: true },
    }),
    prisma.auditLog.findMany({
      where: { action: { in: [...ACCESS_ACTIONS] } },
      orderBy: { at: "desc" },
      take: n,
      select: { at: true, actor: true, action: true, entity: true, ip: true },
    }),
  ]);

  const actorIds = [...admin.map((r) => r.actorLabel), ...access.map((r) => r.actor)];
  const users = await prisma.user.findMany({
    where: { id: { in: [...new Set(actorIds)] } },
    select: { id: true, username: true },
  });
  const usernames = new Map(users.map((u) => [u.id, u.username]));

  const lines: { at: Date; text: string }[] = [
    ...logins.map((r) => ({
      at: r.at,
      text: formatLoginLine({ at: r.at, username: r.username, login: r.login, method: r.method, outcome: r.outcome, ip: r.ip }),
    })),
    ...admin.map((r) => ({
      at: r.createdAt,
      text: formatActionLine(
        { at: r.createdAt, source: "admin", actor: r.actorLabel, action: r.action, targetType: r.targetType, ip: r.ip },
        usernames,
      ),
    })),
    ...access.map((r) => ({
      at: r.at,
      text: formatActionLine(
        { at: r.at, source: "access", actor: r.actor, action: r.action, targetType: r.entity, ip: r.ip },
        usernames,
      ),
    })),
  ]
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .slice(0, n);

  for (const line of lines.reverse()) console.log(line.text);
})()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
