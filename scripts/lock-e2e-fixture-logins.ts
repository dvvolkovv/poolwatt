/**
 * Закрыть вход учёткам-фикстурам, у которых пароль взят из исходника.
 * Пункт 1 дополнения к поручению PLWT от 2026-12-16.
 *
 * Браузерные тесты заводят своих сотрудников и водителей прямо в той базе, на
 * которую смотрит сборка, а пароль у них один и тот же и лежит в публичном
 * репозитории. Если прогон когда-то шёл по боевому сайту — а он шёл, — такие
 * учётки остаются в боевой базе с паролем, который знают все.
 *
 * Скрипт не удаляет ничего: удаление — отдельное решение владельца. Он только
 * подменяет хеш пароля хешем сорока восьми случайных байт, которые тут же
 * выбрасываются: войти по паролю больше нельзя, а сама учётка, её заявки и её
 * следы в журналах остаются на месте. На каждую учётку пишется строка в
 * AuditLog, чтобы подмена сама была видна в журнале.
 *
 *   npx tsx scripts/lock-e2e-fixture-logins.ts            # показать и не трогать
 *   npx tsx scripts/lock-e2e-fixture-logins.ts --apply    # закрыть вход
 */

import { randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { PrismaClient } from "@prisma/client";

/** Пароль, которым фикстуры пользуются в исходниках. Больше их тут нет. */
const FIXTURE_PASSWORDS = ["Pass1234"];

const prisma = new PrismaClient();

async function main() {
  const apply = process.argv.includes("--apply");

  const candidates = await prisma.user.findMany({
    where: { username: { startsWith: "e2e_" } },
    select: { id: true, username: true, passwordHash: true, createdAt: true },
    orderBy: { createdAt: "asc" },
  });

  const weak = candidates.filter(
    (u) =>
      u.passwordHash !== null &&
      FIXTURE_PASSWORDS.some((p) => bcrypt.compareSync(p, u.passwordHash!)),
  );

  console.log(`учёток с префиксом e2e_: ${candidates.length}`);
  console.log(`из них пароль из исходника: ${weak.length}`);
  for (const u of weak) console.log(`  ${u.username}  (${u.createdAt.toISOString()})`);

  if (!apply) {
    console.log("\nпрогон на просмотр. Чтобы закрыть вход: --apply");
    return;
  }

  for (const u of weak) {
    // Сам пароль нигде не сохраняется и никуда не печатается — он не нужен
    // никому: учётка нужна как след, а не как вход.
    const unknowable = randomBytes(48).toString("base64url");
    const hash = await bcrypt.hash(unknowable, 12);
    await prisma.$transaction([
      prisma.user.update({
        where: { id: u.id },
        data: { passwordHash: hash, failedLogins: 0, lockedUntil: null },
      }),
      prisma.auditLog.create({
        data: {
          actor: "ops:e2e-fixture-lockdown",
          entity: "User",
          entityId: u.id,
          action: "user.password.randomised",
          before: { username: u.username, password: "fixture-literal" },
          after: { username: u.username, password: "random-unrecorded" },
        },
      }),
      prisma.session.deleteMany({ where: { userId: u.id } }),
    ]);
    console.log(`закрыт вход: ${u.username}`);
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
