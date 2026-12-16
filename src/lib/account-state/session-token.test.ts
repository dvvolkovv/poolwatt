// Колбэк `jwt` на каждом запросе — пункт 6 дополнения от 2026-12-16.
//
// Четыре проверки отсюда названы владельцем дословно: заблокированный получает
// отказ на следующем же запросе; после смены пароля старый токен не проходит;
// после понижения роли привилегированный вызов отказан сразу; старый токен без
// версии у учётки с поднятой версией не проходит.

import { beforeAll, afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import { blockUser, bumpTokenVersion, setUserRole, unblockUser } from "./account-state";
import {
  issueSessionToken,
  refreshSessionToken,
  type SessionToken,
} from "./session-token";

/** ред. 7 §3 — у каждой смены прав есть действующее лицо. */
const BY = { actor: "test", ip: null };

const PREFIX = "sesstok_";
let userId: string;

async function freshToken(): Promise<SessionToken> {
  const user = await prisma.user.findUniqueOrThrow({
    where: { id: userId },
    select: { username: true, role: true, email: true, tokenVersion: true },
  });
  return {
    sub: userId,
    userId,
    username: user.username,
    role: user.role,
    hasEmail: user.email != null,
    tokenVersion: user.tokenVersion,
  };
}

beforeAll(async () => {
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
  const user = await prisma.user.create({
    data: { username: `${PREFIX}one`, passwordHash: "x", role: "ADMIN" },
  });
  userId = user.id;
});

beforeEach(async () => {
  await prisma.user.update({
    where: { id: userId },
    data: { role: "ADMIN", blockedAt: null, blockedReason: null, tokenVersion: 0 },
  });
});

afterAll(async () => {
  await prisma.auditLog.deleteMany({ where: { entity: "User", entityId: userId } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
});

describe("сверка сеанса с базой на каждом запросе", () => {
  it("живая учётка со сходящейся версией проходит", async () => {
    expect(await refreshSessionToken(await freshToken())).not.toBeNull();
  });

  it("заблокированный получает отказ на следующем же запросе", async () => {
    const token = await freshToken();
    await blockUser(userId, "проверка", BY);
    expect(await refreshSessionToken(token)).toBeNull();
  });

  it("после смены пароля старый токен не проходит", async () => {
    const token = await freshToken();
    await bumpTokenVersion(userId, "password.changed");
    expect(await refreshSessionToken(token)).toBeNull();
  });

  it("после понижения роли права берутся из базы, а не из снимка в токене", async () => {
    const token = await freshToken();
    expect(token.role).toBe("ADMIN");
    await setUserRole(userId, "USER", BY);

    // Снимок в токене — ADMIN, и именно поэтому его мало: токен старой версии
    // не проходит вовсе, а свежий несёт уже новую роль.
    expect(await refreshSessionToken(token)).toBeNull();
    const after = await refreshSessionToken(await freshToken());
    expect(after?.role).toBe("USER");
  });

  it("токен без версии у учётки с поднятой версией не проходит", async () => {
    const token = await freshToken();
    delete (token as { tokenVersion?: number }).tokenVersion;
    // Пока версия нулевая, токен без поля — это версия 0, и он сходится.
    expect(await refreshSessionToken({ ...token })).not.toBeNull();

    await bumpTokenVersion(userId, "ops.fixture-lockdown");
    expect(await refreshSessionToken({ ...token })).toBeNull();
  });

  it("подделанное поле версии не считается совпадением", async () => {
    const token = await freshToken();
    expect(
      await refreshSessionToken({ ...token, tokenVersion: "0" as unknown as number }),
    ).toBeNull();
  });

  it("учётки больше нет — отказ", async () => {
    const token = await freshToken();
    expect(await refreshSessionToken({ ...token, userId: "no-such-id", sub: "no-such-id" })).toBeNull();
  });

  it("ник и признак почты тоже освежаются", async () => {
    const token = await freshToken();
    await prisma.user.update({
      where: { id: userId },
      data: { email: `${PREFIX}one@example.com` },
    });
    const after = await refreshSessionToken(token);
    expect(after?.hasEmail).toBe(true);
    await prisma.user.update({ where: { id: userId }, data: { email: null } });
  });

  it("токен без userId опирается на sub — так приходит сеанс Taler ID", async () => {
    const token = await freshToken();
    delete (token as { userId?: string }).userId;
    const after = await refreshSessionToken({ ...token });
    expect(after?.userId).toBe(userId);
  });
});

// Пункт 0 дополнения (ред. 5) — ошибка в пункте 6: на выписке токен версии ещё
// не несёт, и сверка версии отказывала учётке с поднятой версией. То есть
// после смены пароля, смены роли или разблокировки войти было нельзя вовсе.
// Выписка смотрит только на «учётка есть и не заблокирована», а версию берёт из
// базы; сверка версии остаётся для следующих запросов.
describe("выписка нового токена при входе", () => {
  /** То, с чем колбэк `jwt` приходит на входе: версии в токене ещё нет. */
  function tokenAtSignIn(): SessionToken {
    return { sub: userId, userId, username: `${PREFIX}one`, role: "ADMIN", hasEmail: false };
  }

  it("после смены пароля вход новым паролем проходит", async () => {
    await bumpTokenVersion(userId, "password.changed");
    const issued = await issueSessionToken(tokenAtSignIn());
    expect(issued).not.toBeNull();
    expect(issued!.tokenVersion).toBe(1);
  });

  it("после смены роли вход проходит, и роль в токене — свежая", async () => {
    await setUserRole(userId, "USER", BY);
    const issued = await issueSessionToken(tokenAtSignIn());
    expect(issued).not.toBeNull();
    expect(issued!.role).toBe("USER");
    expect(issued!.tokenVersion).toBe(1);
  });

  it("после разблокировки вход проходит", async () => {
    await blockUser(userId, "проверка", BY);
    await unblockUser(userId, BY);
    const issued = await issueSessionToken(tokenAtSignIn());
    expect(issued).not.toBeNull();
    expect(issued!.tokenVersion).toBe(2);
  });

  it("вход через Taler ID: в токене только sub, версия всё равно берётся из базы", async () => {
    await bumpTokenVersion(userId, "password.changed");
    const issued = await issueSessionToken({ sub: userId } as SessionToken);
    expect(issued).not.toBeNull();
    expect(issued!.userId).toBe(userId);
    expect(issued!.tokenVersion).toBe(1);
  });

  it("заблокированная учётка не входит и новым входом — выписка отказывает", async () => {
    await blockUser(userId, "проверка", BY);
    expect(await issueSessionToken(tokenAtSignIn())).toBeNull();
  });

  it("учётки нет — выписка отказывает", async () => {
    expect(await issueSessionToken({ sub: "no-such-id" } as SessionToken)).toBeNull();
  });

  it("после выписки версия в токене равна версии учётки: следующий запрос проходит", async () => {
    await bumpTokenVersion(userId, "password.changed");
    const issued = (await issueSessionToken(tokenAtSignIn()))!;
    expect(await refreshSessionToken(issued)).not.toBeNull();

    // А вот после следующего подъёма версии — уже нет: сверка работает.
    await bumpTokenVersion(userId, "role.changed");
    expect(await refreshSessionToken(issued)).toBeNull();
  });

  it("старый токен прежней версии не проходит и после новой выписки", async () => {
    const old = { ...tokenAtSignIn(), tokenVersion: 0 };
    await bumpTokenVersion(userId, "password.changed");
    await issueSessionToken(tokenAtSignIn());
    expect(await refreshSessionToken(old)).toBeNull();
  });
});
