// Отправитель: закрытый гейт, мёртвый токен и итог, по которому вызывающие
// пишут перечень каналов.

import { generateKeyPairSync } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import { prisma } from "@/lib/prisma";

import { sendPushToUser } from "./send";
import { registerPushToken } from "./token-store";

const SUFFIX = "push-send-test";
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

const OPEN_ENV = {
  FCM_PROJECT_ID: "poolwatt-test",
  FCM_CLIENT_EMAIL: "sender@poolwatt-test.iam.gserviceaccount.com",
  FCM_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
};

const MESSAGE = { title: "Авария", body: "Инвертор молчит" };

async function makeUser(): Promise<string> {
  const user = await prisma.user.upsert({
    where: { username: `driver-${SUFFIX}` },
    update: {},
    create: { username: `driver-${SUFFIX}`, passwordHash: null },
  });
  return user.id;
}

async function cleanup() {
  await prisma.pushToken.deleteMany({ where: { user: { username: { endsWith: SUFFIX } } } });
  await prisma.user.deleteMany({ where: { username: { endsWith: SUFFIX } } });
}

beforeEach(cleanup);
afterAll(cleanup);

describe("sendPushToUser — гейт", () => {
  it("при закрытом гейте не отправляет и не падает", async () => {
    // Все шесть мест сначала отправляют письмо. Упавший push не должен
    // отменять письмо, поэтому закрытый гейт — ответ, а не исключение.
    const userId = await makeUser();
    await registerPushToken({ userId, token: "fcm-closed", platform: "ANDROID" });
    const send = vi.fn();

    const out = await sendPushToUser(userId, MESSAGE, {}, { send });

    expect(out).toMatchObject({ sent: 0, failed: 0, revoked: 0, skipped: "gate-closed" });
    expect(send).not.toHaveBeenCalled();
  });

  it("без единого устройства отправка пропускается с другой причиной", async () => {
    const userId = await makeUser();
    const send = vi.fn();

    const out = await sendPushToUser(userId, MESSAGE, OPEN_ENV, { send });

    expect(out).toMatchObject({ sent: 0, skipped: "no-devices" });
    expect(send).not.toHaveBeenCalled();
  });
});

describe("sendPushToUser — отправка", () => {
  it("шлёт на все живые устройства и считает отправленное", async () => {
    const userId = await makeUser();
    await registerPushToken({ userId, token: "fcm-1", platform: "IOS" });
    await registerPushToken({ userId, token: "fcm-2", platform: "ANDROID" });
    const send = vi.fn().mockResolvedValue({ ok: true, unregistered: false });

    const out = await sendPushToUser(userId, MESSAGE, OPEN_ENV, { send });

    expect(out).toMatchObject({ sent: 2, failed: 0, revoked: 0, skipped: null });
    expect(send.mock.calls.map((c) => c[0]).sort()).toEqual(["fcm-1", "fcm-2"]);
  });

  it("двигает отметку устройства: по ней видно, что уведомления доходят", async () => {
    const userId = await makeUser();
    const row = await registerPushToken({ userId, token: "fcm-seen", platform: "IOS" });
    await new Promise((resolve) => setTimeout(resolve, 5));

    await sendPushToUser(userId, MESSAGE, OPEN_ENV, {
      send: vi.fn().mockResolvedValue({ ok: true, unregistered: false }),
    });

    const after = await prisma.pushToken.findUnique({ where: { id: row.id } });
    expect(after!.lastSeenAt.getTime()).toBeGreaterThan(row.lastSeenAt.getTime());
  });

  it("«такого устройства нет» закрывает токен", async () => {
    const userId = await makeUser();
    await registerPushToken({ userId, token: "fcm-gone", platform: "ANDROID" });
    const send = vi.fn().mockResolvedValue({ ok: false, unregistered: true, error: "UNREGISTERED" });

    const out = await sendPushToUser(userId, MESSAGE, OPEN_ENV, { send });

    expect(out).toMatchObject({ sent: 0, failed: 1, revoked: 1 });
    const row = await prisma.pushToken.findUnique({ where: { token: "fcm-gone" } });
    expect(row?.revokedReason).toBe("provider-unregistered");
  });

  it("временный отказ провайдера токен не трогает", async () => {
    // 503, таймаут и незагруженный ключ APNs — это о нас или о провайдере.
    // Отозвать по ним токен значило бы отключить уведомления живому человеку.
    const userId = await makeUser();
    await registerPushToken({ userId, token: "fcm-503", platform: "IOS" });
    const send = vi
      .fn()
      .mockResolvedValue({ ok: false, unregistered: false, error: "UNAVAILABLE: 503" });

    const out = await sendPushToUser(userId, MESSAGE, OPEN_ENV, { send });

    expect(out).toMatchObject({ sent: 0, failed: 1, revoked: 0 });
    const row = await prisma.pushToken.findUnique({ where: { token: "fcm-503" } });
    expect(row?.revokedAt).toBeNull();
  });

  it("падение отправителя не роняет вызывающего", async () => {
    const userId = await makeUser();
    await registerPushToken({ userId, token: "fcm-boom", platform: "IOS" });
    const send = vi.fn().mockRejectedValue(new Error("сеть легла"));

    const out = await sendPushToUser(userId, MESSAGE, OPEN_ENV, { send });

    expect(out).toMatchObject({ sent: 0, failed: 1, revoked: 0 });
    expect(out.errors[0]).toMatch(/сеть легла/);
  });

  it("в итоге нет самого токена: ему место только в отправке", async () => {
    const userId = await makeUser();
    await registerPushToken({ userId, token: "fcm-secret-value", platform: "IOS" });
    const send = vi
      .fn()
      .mockResolvedValue({ ok: false, unregistered: false, error: "UNAVAILABLE" });

    const out = await sendPushToUser(userId, MESSAGE, OPEN_ENV, { send });

    expect(JSON.stringify(out)).not.toContain("fcm-secret-value");
    // Хвост в итоге есть: по нему находят строку в перечне устройств.
    expect(out.errors[0]).toContain("…-value");
  });
});
