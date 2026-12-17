// Права и вход в журнале — ред. 7 §3. На каждый вид — своя проверка: «смена
// роли пишет user.role.changed», и так далее. Смена пароля пишется без
// значений. `grant-admin.ts` без записи в журнал — красный: скрипт гоняется
// по-настоящему, как его запускает человек.
//
// Ходит в репетиционную базу (CLAUDE.md, «Known gotchas»). Только в неё:
// сторож src/test-setup.ts подменяет клиент на любой другой базе, а здесь —
// второй слой, свой отказ до первого запроса (ревью 7b, dex-53 16.12, А1).
// Тест заводит учётки accaud_*, даёт одной ADMIN и в конце удаляет свои строки
// журналов — на боевой базе это была бы запись и удаление боевого журнала.

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { hashPassword } from "@/lib/password";
import { blockUser, setUserRole, unblockUser } from "@/lib/account-state/account-state";
import { changePassword, setFirstPassword } from "@/lib/account/settings-service";
import { resetPasswordByToken } from "@/lib/password-reset";
import { beginEnrolment, confirmEnrolment, disableTwoFactor } from "@/lib/two-factor/two-factor";
import { codeAt, stepFor } from "@/lib/two-factor/totp";
import { applyVerifiedEmail } from "@/lib/email-verification";
import { mintToken, revokeToken } from "@/lib/api-tokens/token-service";
import { auditSnapshot, AUDIT_FIELDS, FORBIDDEN_FIELD } from "./fields";
import { REFUSED_DATABASE_URL, testDatabaseVerdict } from "@/lib/testing/test-env-guard";

// Второй слой: адрес из окружения — только репетиционная база. Мёртвый адрес
// сторожа test-setup тоже отказ, но со своей строкой.
const verdict = testDatabaseVerdict(process.env.DATABASE_URL);
if (!verdict.ok || process.env.DATABASE_URL === REFUSED_DATABASE_URL) {
  throw new Error(
    `access-audit.test.ts: только на poolwatt_test — ${verdict.ok ? "сторож test-setup уже отказал" : verdict.reason}`,
  );
}

const PREFIX = "accaud_";
const OLD_PASSWORD = "Old-pass-1234";
const NEW_PASSWORD = "New-pass-5678";
const BY = { actor: "admin-for-test", ip: "203.0.113.5" };

let userId: string;
let talerOnlyId: string;

async function last(action: string, entityId = userId) {
  return prisma.auditLog.findFirst({ where: { action, entityId }, orderBy: { at: "desc" } });
}

async function cleanup() {
  const users = await prisma.user.findMany({ where: { username: { startsWith: PREFIX } }, select: { id: true } });
  const ids = users.map((u) => u.id);
  await prisma.auditLog.deleteMany({ where: { OR: [{ entityId: { in: ids } }, { actor: { in: ids } }] } });
  await prisma.adminAuditLog.deleteMany({ where: { targetId: { in: ids } } });
  await prisma.userApiToken.deleteMany({ where: { userId: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: ids } } });
}

beforeAll(async () => {
  await cleanup();
  userId = (
    await prisma.user.create({
      data: { username: `${PREFIX}one`, passwordHash: await hashPassword(OLD_PASSWORD), email: "accaud-old@example.com" },
    })
  ).id;
  talerOnlyId = (await prisma.user.create({ data: { username: `${PREFIX}taler` } })).id;
});

afterAll(cleanup);

describe("права", () => {
  it("смена роли пишет user.role.changed: кто, до, после, адрес", async () => {
    expect(await setUserRole(userId, "ADMIN", BY)).toBe(true);
    const row = await last("user.role.changed");
    expect(row).toMatchObject({ actor: BY.actor, entity: "User", ip: BY.ip });
    expect(row?.before).toMatchObject({ role: "USER" });
    expect(row?.after).toMatchObject({ role: "ADMIN" });
    await setUserRole(userId, "USER", BY);
  });

  it("роль, которая уже такая, строки не пишет", async () => {
    const before = await prisma.auditLog.count({ where: { action: "user.role.changed", entityId: userId } });
    expect(await setUserRole(userId, "USER", BY)).toBe(false);
    expect(await prisma.auditLog.count({ where: { action: "user.role.changed", entityId: userId } })).toBe(before);
  });

  it("блокировка пишет user.blocked, разблокировка — user.unblocked", async () => {
    await blockUser(userId, "проверка", BY);
    const blocked = await last("user.blocked");
    expect(blocked).toMatchObject({ actor: BY.actor, ip: BY.ip });
    expect(blocked?.before).toMatchObject({ blockedAt: null });
    expect(blocked?.after).toMatchObject({ blockedReason: "проверка" });

    await unblockUser(userId, BY);
    const unblocked = await last("user.unblocked");
    expect(unblocked?.after).toMatchObject({ blockedAt: null, blockedReason: null });
  });

  it("в «до» и «после» нет ни хеша пароля, ни версии токенов", async () => {
    // `user.tokens.revoked` версию несёт нарочно — это не «до» и «после» учётки.
    const rows = await prisma.auditLog.findMany({
      where: { entityId: userId, action: { in: ["user.role.changed", "user.blocked", "user.unblocked"] } },
    });
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      const text = JSON.stringify([row.before, row.after]);
      expect(text).not.toMatch(/passwordHash|\$2[aby]\$/);
      expect(text).not.toMatch(/tokenVersion/);
    }
  });
});

describe("пароль — три пути, без значений", () => {
  it("смена в настройках пишет user.password.changed", async () => {
    await changePassword(userId, { currentPassword: OLD_PASSWORD, newPassword: NEW_PASSWORD });
    const row = await last("user.password.changed");
    expect(row).toMatchObject({ actor: userId });
    expect(row?.after).toMatchObject({ path: "settings.change" });
    const text = JSON.stringify(row);
    expect(text).not.toContain(OLD_PASSWORD);
    expect(text).not.toContain(NEW_PASSWORD);
    expect(text).not.toMatch(/\$2[aby]\$/);
  });

  it("первый пароль учётки Taler ID пишет user.password.changed", async () => {
    await setFirstPassword(talerOnlyId, NEW_PASSWORD);
    const row = await last("user.password.changed", talerOnlyId);
    expect(row?.after).toMatchObject({ path: "settings.first" });
    expect(JSON.stringify(row)).not.toContain(NEW_PASSWORD);
  });

  it("сброс по ссылке из письма пишет user.password.changed", async () => {
    const token = `${PREFIX}reset-${Date.now()}`;
    await prisma.passwordResetToken.create({
      data: { token, userId, expiresAt: new Date(Date.now() + 3_600_000) },
    });
    await resetPasswordByToken(token, OLD_PASSWORD);
    const row = await last("user.password.changed");
    expect(row?.after).toMatchObject({ path: "email.reset" });
    const text = JSON.stringify(row);
    expect(text).not.toContain(OLD_PASSWORD);
    expect(text).not.toContain(token);
  });
});

describe("второй фактор, почта, токены", () => {
  it("включение и выключение 2FA пишут two_factor.enabled и two_factor.disabled", async () => {
    const started = await beginEnrolment(userId, "accaud@example.com");
    await confirmEnrolment(userId, codeAt(started.secret, stepFor(Date.now()) - 1));
    const enabled = await last("two_factor.enabled");
    expect(enabled).toMatchObject({ actor: userId, entity: "UserTwoFactor" });
    expect(JSON.stringify(enabled)).not.toContain(started.secret);

    await disableTwoFactor(userId);
    expect(await last("two_factor.disabled")).toMatchObject({ actor: userId });
  });

  it("смена почты пишет user.email.changed с прежним и новым адресом", async () => {
    await applyVerifiedEmail({ userId, email: "accaud-new@example.com", previous: "accaud-old@example.com" });
    const row = await last("user.email.changed");
    expect(row?.before).toEqual({ email: "accaud-old@example.com" });
    expect(row?.after).toEqual({ email: "accaud-new@example.com" });
  });

  it("выдача и отзыв токена /v1 пишутся без самого токена", async () => {
    const minted = await mintToken(userId, { name: "audit", scopes: ["read"] });
    const issued = await last("api_token.minted", minted.id);
    expect(issued).toMatchObject({ actor: userId, entity: "UserApiToken" });
    expect(JSON.stringify(issued)).not.toContain(minted.token);
    expect(JSON.stringify(issued)).not.toMatch(/tokenHash/);

    await revokeToken(userId, minted.id);
    expect(await last("api_token.revoked", minted.id)).toMatchObject({ actor: userId });
  });

  it("ключи сетей пишутся на всех четырёх дверях", () => {
    const root = process.cwd();
    const sites = [
      "src/app/api/v1/charger-operators/[id]/api-keys/route.ts",
      "src/app/api/v1/charger-operators/[id]/api-keys/[keyId]/route.ts",
      "src/app/[locale]/me/charger-operator/actions.ts",
    ];
    const text = sites.map((f) => readFileSync(join(root, f), "utf8")).join("\n");
    expect(text.match(/"network\.key\.issued"/g)).toHaveLength(2);
    expect(text.match(/"network\.key\.revoked"/g)).toHaveLength(2);
  });
});

describe("белый список", () => {
  it("ни одно поле белого списка не похоже на секрет", () => {
    for (const [entity, fields] of Object.entries(AUDIT_FIELDS)) {
      for (const field of fields) expect(FORBIDDEN_FIELD.test(field), `${entity}.${field}`).toBe(false);
    }
  });

  it("лишнее поле не проходит, даже если его передали", () => {
    expect(auditSnapshot("User", { id: "u", role: "USER", passwordHash: "$2a$12$x", tokenVersion: 3 })).toEqual({
      id: "u",
      role: "USER",
    });
  });
});

describe("grant-admin.ts", () => {
  it("пишет user.role.changed и строку журнала администраторов от имени скрипта", async () => {
    // tsx из node_modules, а не npx: npx без --no-install скачал бы его из реестра.
    execFileSync(join(process.cwd(), "node_modules", ".bin", "tsx"), ["scripts/grant-admin.ts", `${PREFIX}one`], {
      cwd: process.cwd(),
      env: process.env,
      stdio: "pipe",
      timeout: 60_000,
    });
    const row = await last("user.role.changed");
    expect(row?.actor).toMatch(/^script:grant-admin@.+/);
    expect(row?.after).toMatchObject({ role: "ADMIN" });
    const admin = await prisma.adminAuditLog.findFirst({
      where: { action: "user.role.changed", targetId: userId },
      orderBy: { createdAt: "desc" },
    });
    expect(admin).toMatchObject({ actorId: null, targetType: "User" });
    expect(admin?.actorLabel).toMatch(/^script:grant-admin@.+/);
    expect(admin?.after).toMatchObject({ role: "ADMIN" });
    await setUserRole(userId, "USER", BY);
  }, 90_000);
});
