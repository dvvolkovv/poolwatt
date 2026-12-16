// Пункт 6 дополнения к поручению PLWT от 2026-12-16 — гашение выданных токенов.
//
// Сеанс браузера это JWT на 30 суток, и сам по себе он не отзывается: пока
// колбэк `jwt` ничего не сверял, ни блокировка, ни смена пароля, ни понижение
// роли не действовали до конца срока. Здесь проверяется ядро сверки: свежее
// состояние учётки, разбор версии из токена и четыре повода её поднять.

import { beforeAll, afterAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/prisma";
import {
  accountRefusal,
  blockUser,
  bumpTokenVersion,
  readAccountState,
  setUserRole,
  tokenVersionOf,
  unblockUser,
} from "./account-state";

/** ред. 7 §3 — у каждой смены прав есть действующее лицо. */
const BY = { actor: "test", ip: null };

const PREFIX = "acctstate_";
let userId: string;

beforeAll(async () => {
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
  const user = await prisma.user.create({
    data: { username: `${PREFIX}one`, passwordHash: "x", role: "USER" },
  });
  userId = user.id;
});

afterAll(async () => {
  await prisma.auditLog.deleteMany({ where: { entity: "User", entityId: userId } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
});

describe("версия токена", () => {
  it("токен без версии — это версия 0, а не «проверку пропустить»", () => {
    expect(tokenVersionOf({})).toBe(0);
    expect(tokenVersionOf({ tokenVersion: undefined })).toBe(0);
    expect(tokenVersionOf({ tokenVersion: null })).toBe(0);
  });

  it("чужое значение в поле версии не считается совпадением ни с чем", () => {
    expect(tokenVersionOf({ tokenVersion: "7" })).toBe(-1);
    expect(tokenVersionOf({ tokenVersion: 1.5 })).toBe(-1);
    expect(tokenVersionOf({ tokenVersion: {} })).toBe(-1);
  });

  it("целое значение берётся как есть", () => {
    expect(tokenVersionOf({ tokenVersion: 3 })).toBe(3);
  });
});

describe("свежее состояние учётки", () => {
  it("читается из базы и несёт роль, версию и блокировку", async () => {
    const state = await readAccountState(userId);
    expect(state).toMatchObject({
      id: userId,
      username: `${PREFIX}one`,
      role: "USER",
      tokenVersion: 0,
      blockedAt: null,
    });
  });

  it("удалённой учётки нет вовсе", async () => {
    expect(await readAccountState("no-such-user-id")).toBeNull();
  });
});

describe("отказ", () => {
  it("нет учётки — отказ", () => {
    expect(accountRefusal(null, 0)).toBe("no-account");
  });

  it("заблокирована — отказ, даже если версия сходится", async () => {
    const state = { ...(await readAccountState(userId))!, blockedAt: new Date() };
    expect(accountRefusal(state, state.tokenVersion)).toBe("blocked");
  });

  it("версия не сходится — отказ", async () => {
    const state = (await readAccountState(userId))!;
    expect(accountRefusal(state, state.tokenVersion + 1)).toBe("stale-token");
  });

  it("токен без версии при поднятой версии — отказ", async () => {
    const state = { ...(await readAccountState(userId))!, tokenVersion: 1 };
    expect(accountRefusal(state, tokenVersionOf({}))).toBe("stale-token");
  });

  it("всё сходится — отказа нет", async () => {
    const state = (await readAccountState(userId))!;
    expect(accountRefusal(state, state.tokenVersion)).toBeNull();
  });
});

describe("поводы поднять версию", () => {
  it("поднятие версии растит её на единицу и пишет в журнал", async () => {
    const before = (await readAccountState(userId))!.tokenVersion;
    await bumpTokenVersion(userId, "password.changed");
    const after = (await readAccountState(userId))!.tokenVersion;
    expect(after).toBe(before + 1);

    const entry = await prisma.auditLog.findFirst({
      where: { entity: "User", entityId: userId, action: "user.tokens.revoked" },
      orderBy: { at: "desc" },
    });
    expect(entry?.after).toMatchObject({ reason: "password.changed", tokenVersion: after });
  });

  it("блокировка поднимает версию и проставляет причину", async () => {
    const before = (await readAccountState(userId))!.tokenVersion;
    await blockUser(userId, "проверка", BY);
    const state = (await readAccountState(userId))!;
    expect(state.blockedAt).not.toBeNull();
    expect(state.blockedReason).toBe("проверка");
    expect(state.tokenVersion).toBe(before + 1);
  });

  it("разблокировка снимает отметку и тоже поднимает версию", async () => {
    const before = (await readAccountState(userId))!.tokenVersion;
    await unblockUser(userId, BY);
    const state = (await readAccountState(userId))!;
    expect(state.blockedAt).toBeNull();
    expect(state.blockedReason).toBeNull();
    expect(state.tokenVersion).toBe(before + 1);
  });

  it("смена роли поднимает версию: права берутся из свежей роли", async () => {
    const before = (await readAccountState(userId))!.tokenVersion;
    await setUserRole(userId, "ADMIN", BY);
    const up = (await readAccountState(userId))!;
    expect(up.role).toBe("ADMIN");
    expect(up.tokenVersion).toBe(before + 1);

    await setUserRole(userId, "USER", BY);
    const down = (await readAccountState(userId))!;
    expect(down.role).toBe("USER");
    expect(down.tokenVersion).toBe(before + 2);
  });

  it("роль, которая и так такая, версию не трогает", async () => {
    const before = (await readAccountState(userId))!.tokenVersion;
    await setUserRole(userId, "USER", BY);
    expect((await readAccountState(userId))!.tokenVersion).toBe(before);
  });
});
