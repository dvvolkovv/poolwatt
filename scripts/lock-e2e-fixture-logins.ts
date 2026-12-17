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
 * ред. 7 §2, §3 — подмена пароля это смена пароля, и пишется она как все:
 * `user.password.changed` без значений (путь — `ops.fixture-lockdown`), плюс
 * строка журнала действий администраторов от «script:lock-e2e-fixture-logins@…».
 *
 *   ./node_modules/.bin/tsx scripts/lock-e2e-fixture-logins.ts            # показать и не трогать
 *   ./node_modules/.bin/tsx scripts/lock-e2e-fixture-logins.ts --apply    # закрыть вход
 */

import "./load-env"; // .env.local до клиента базы: tsx его сам не грузит (17.12)
import { randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import { PrismaClient } from "@prisma/client";
import { bumpTokenVersion } from "../src/lib/account-state/account-state";
import { writeAccessAudit } from "../src/lib/audit/access-audit";
import { actorLabel, recordAdminAction, scriptActor } from "../src/lib/audit/admin-log";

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

  const actor = scriptActor("lock-e2e-fixture-logins");
  const by = { actor: actorLabel(actor), ip: null };
  for (const u of weak) {
    // Сам пароль нигде не сохраняется и никуда не печатается — он не нужен
    // никому: учётка нужна как след, а не как вход.
    const unknowable = randomBytes(48).toString("base64url");
    const hash = await bcrypt.hash(unknowable, 12);
    await prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: u.id },
        data: { passwordHash: hash, failedLogins: 0, lockedUntil: null },
      });
      // Без значений: ни старого литерала, ни нового пароля — только путь.
      await writeAccessAudit(tx, {
        by,
        action: "user.password.changed",
        entity: "User",
        entityId: u.id,
        details: { path: "ops.fixture-lockdown" },
      });
      await recordAdminAction(
        {
          actor,
          action: "user.password.changed",
          targetType: "User",
          targetId: u.id,
          details: { path: "ops.fixture-lockdown" },
        },
        tx,
      );
      await tx.session.deleteMany({ where: { userId: u.id } });
    });
    console.log(`закрыт вход: ${u.username}`);
  }

  // Пункты 3 и 6 дополнения от 2026-12-16.
  //
  // Строки `Session` — по всем `e2e_`, а не только по тем, у кого пароль
  // сошёлся с литералом. Строк этих, впрочем, не бывает вовсе: сеанс браузера
  // — JWT, и при стратегии `jwt` Auth.js в эту таблицу не пишет. Поэтому
  // удаление здесь — уборка, а не гашение.
  const sessions = await prisma.session.deleteMany({
    where: { user: { username: { startsWith: "e2e_" } } },
  });
  console.log(`удалено строк Session по всем e2e_: ${sessions.count}`);

  // Гасит выданные токены именно это: версия. Поднимается всем учёткам
  // префикса, а не только тем, чей пароль пришлось подменить, — токен мог
  // быть выписан любой из них.
  for (const u of candidates) {
    const version = await bumpTokenVersion(u.id, "ops.fixture-lockdown");
    console.log(`погашены токены: ${u.username} → версия ${version}`);
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
