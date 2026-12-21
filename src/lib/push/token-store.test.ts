// Токены устройств: регистрация, переезд между учётками и отзыв.

import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { prisma } from "@/lib/prisma";

import {
  listPushDevices,
  registerPushToken,
  revokePushToken,
  revokeTokenValue,
  tokensForUser,
} from "./token-store";

const SUFFIX = "push-token-test";

async function makeUser(name: string): Promise<string> {
  const user = await prisma.user.upsert({
    where: { username: `${name}-${SUFFIX}` },
    update: {},
    create: { username: `${name}-${SUFFIX}`, passwordHash: null },
  });
  return user.id;
}

async function cleanup() {
  await prisma.pushToken.deleteMany({ where: { user: { username: { endsWith: SUFFIX } } } });
  await prisma.user.deleteMany({ where: { username: { endsWith: SUFFIX } } });
}

beforeEach(cleanup);
afterAll(cleanup);

describe("registerPushToken", () => {
  it("заводит токен устройства", async () => {
    const userId = await makeUser("driver");

    const row = await registerPushToken({
      userId,
      token: "fcm-aaa",
      platform: "ANDROID",
      deviceName: "Pixel 8",
      locale: "ru",
      appVersion: "1.0.4",
    });

    expect(row).toMatchObject({ userId, platform: "ANDROID", deviceName: "Pixel 8" });
    expect(row.revokedAt).toBeNull();
    expect(await tokensForUser(userId)).toEqual(["fcm-aaa"]);
  });

  it("повтор того же токена не плодит строк, а двигает отметку и имя", async () => {
    const userId = await makeUser("driver");
    const first = await registerPushToken({ userId, token: "fcm-aaa", platform: "IOS" });
    await new Promise((resolve) => setTimeout(resolve, 5));

    const again = await registerPushToken({
      userId,
      token: "fcm-aaa",
      platform: "IOS",
      deviceName: "iPhone 15",
    });

    expect(again.id).toBe(first.id);
    expect(again.deviceName).toBe("iPhone 15");
    expect(again.lastSeenAt.getTime()).toBeGreaterThan(first.lastSeenAt.getTime());
    expect(await prisma.pushToken.count({ where: { userId } })).toBe(1);
  });

  it("токен переезжает к другой учётке, а прежняя строка закрывается", async () => {
    // Телефон перепродан или на нём вошли другой учёткой. Оставить токен
    // прежнему владельцу — значит рассказать чужому человеку о чужих деньгах.
    const seller = await makeUser("seller");
    const buyer = await makeUser("buyer");
    await registerPushToken({ userId: seller, token: "fcm-moved", platform: "ANDROID" });

    const moved = await registerPushToken({ userId: buyer, token: "fcm-moved", platform: "ANDROID" });

    expect(moved.userId).toBe(buyer);
    expect(await tokensForUser(seller)).toEqual([]);
    expect(await tokensForUser(buyer)).toEqual(["fcm-moved"]);

    const closed = await prisma.pushToken.findFirst({
      where: { userId: seller, revokedAt: { not: null } },
    });
    expect(closed?.revokedReason).toBe("rebound");
  });

  it("отозванный токен можно зарегистрировать заново", async () => {
    const userId = await makeUser("driver");
    const row = await registerPushToken({ userId, token: "fcm-back", platform: "WEB" });
    await revokePushToken(userId, row.id);
    expect(await tokensForUser(userId)).toEqual([]);

    await registerPushToken({ userId, token: "fcm-back", platform: "WEB" });
    expect(await tokensForUser(userId)).toEqual(["fcm-back"]);
  });
});

describe("отзыв", () => {
  it("своё устройство выключается с причиной «сам»", async () => {
    const userId = await makeUser("driver");
    const row = await registerPushToken({ userId, token: "fcm-off", platform: "IOS" });

    expect(await revokePushToken(userId, row.id)).toBe(true);
    const after = await prisma.pushToken.findUnique({ where: { id: row.id } });
    expect(after?.revokedReason).toBe("self");
    // Строка остаётся: по ней видно, почему уведомления перестали приходить.
    expect(after).not.toBeNull();
  });

  it("чужое устройство выключить нельзя", async () => {
    const mine = await makeUser("mine");
    const other = await makeUser("other");
    const row = await registerPushToken({ userId: other, token: "fcm-alien", platform: "IOS" });

    expect(await revokePushToken(mine, row.id)).toBe(false);
    expect(await tokensForUser(other)).toEqual(["fcm-alien"]);
  });

  it("провайдер сказал «такого устройства нет» — токен закрывается причиной", async () => {
    const userId = await makeUser("driver");
    await registerPushToken({ userId, token: "fcm-dead", platform: "ANDROID" });

    await revokeTokenValue("fcm-dead", "provider-unregistered");

    const row = await prisma.pushToken.findUnique({ where: { token: "fcm-dead" } });
    expect(row?.revokedReason).toBe("provider-unregistered");
    expect(await tokensForUser(userId)).toEqual([]);
  });
});

describe("перечень устройств", () => {
  it("показывает живые, новое сверху, и не показывает выключенные", async () => {
    const userId = await makeUser("driver");
    const off = await registerPushToken({ userId, token: "fcm-1", platform: "IOS" });
    await registerPushToken({ userId, token: "fcm-2", platform: "ANDROID", deviceName: "Pixel" });
    await revokePushToken(userId, off.id);

    const devices = await listPushDevices(userId);

    expect(devices).toHaveLength(1);
    expect(devices[0]).toMatchObject({ platform: "ANDROID", deviceName: "Pixel" });
    // Сам токен наружу не отдаётся: по списку устройство узнают по имени.
    expect(JSON.stringify(devices)).not.toContain("fcm-2");
  });
});
