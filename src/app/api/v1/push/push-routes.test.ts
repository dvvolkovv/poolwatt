// §25 — три метода «телефон ↔ бэкенд»: зарегистрировать токен, посмотреть свои
// устройства, выключить одно из них.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

import { prisma } from "@/lib/prisma";

const session = vi.fn();
vi.mock("@/lib/auth", () => ({ auth: () => session() }));

const PREFIX = "test_push_";

let register: typeof import("@/app/api/v1/push/tokens/route").POST;
let list: typeof import("@/app/api/v1/push/tokens/route").GET;
let drop: typeof import("@/app/api/v1/push/tokens/[id]/route").DELETE;

let mine = "";
let theirs = "";

async function wipe() {
  await prisma.pushToken.deleteMany({ where: { user: { username: { startsWith: PREFIX } } } });
  await prisma.user.deleteMany({ where: { username: { startsWith: PREFIX } } });
}

function post(body: unknown): NextRequest {
  return new NextRequest("http://127.0.0.1/api/v1/push/tokens", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const TOKEN = "fcm-token-of-this-phone-0001";

beforeAll(async () => {
  register = (await import("@/app/api/v1/push/tokens/route")).POST;
  list = (await import("@/app/api/v1/push/tokens/route")).GET;
  drop = (await import("@/app/api/v1/push/tokens/[id]/route")).DELETE;
});

beforeEach(async () => {
  await wipe();
  mine = (await prisma.user.create({ data: { username: `${PREFIX}mine` } })).id;
  theirs = (await prisma.user.create({ data: { username: `${PREFIX}theirs` } })).id;
  session.mockResolvedValue({ user: { id: mine } });
});

afterAll(wipe);

describe("POST /v1/push/tokens", () => {
  it("без сеанса — 401, и в базе ничего", async () => {
    session.mockResolvedValue(null);

    const response = await register(post({ token: TOKEN, platform: "IOS" }));

    expect(response.status).toBe(401);
    expect(await prisma.pushToken.count()).toBe(0);
  });

  it("регистрирует устройство этого счёта", async () => {
    const response = await register(
      post({ token: TOKEN, platform: "ANDROID", deviceName: "Pixel 8", locale: "ru" }),
    );

    expect(response.status).toBe(201);
    const body = await response.json();
    expect(body.device).toMatchObject({ platform: "ANDROID", deviceName: "Pixel 8" });
    // Токен в ответе не возвращается: по нему шлют уведомления от нашего имени.
    expect(JSON.stringify(body)).not.toContain(TOKEN);

    const row = await prisma.pushToken.findUnique({ where: { token: TOKEN } });
    expect(row?.userId).toBe(mine);
  });

  it("тело не по схеме — 422, как у остальных методов /v1", async () => {
    expect((await register(post({ token: "short", platform: "IOS" }))).status).toBe(422);
    expect((await register(post({ token: TOKEN, platform: "NOKIA" }))).status).toBe(422);
    expect(await prisma.pushToken.count()).toBe(0);
  });
});

describe("GET /v1/push/tokens", () => {
  it("отдаёт свои устройства и ни одного чужого", async () => {
    await register(post({ token: TOKEN, platform: "IOS", deviceName: "iPhone" }));
    await prisma.pushToken.create({
      data: { userId: theirs, token: "fcm-alien-token-0002", platform: "ANDROID" },
    });

    const body = await (await list()).json();

    expect(body.devices).toHaveLength(1);
    expect(body.devices[0]).toMatchObject({ platform: "IOS", deviceName: "iPhone" });
    expect(JSON.stringify(body)).not.toContain("fcm-");
  });

  it("без сеанса — 401", async () => {
    session.mockResolvedValue(null);
    expect((await list()).status).toBe(401);
  });
});

describe("DELETE /v1/push/tokens/{id}", () => {
  it("выключает своё устройство", async () => {
    const created = await (await register(post({ token: TOKEN, platform: "IOS" }))).json();

    const response = await drop(new Request("http://127.0.0.1"), {
      params: Promise.resolve({ id: created.device.id }),
    });

    expect(response.status).toBe(204);
    const row = await prisma.pushToken.findUnique({ where: { token: TOKEN } });
    expect(row?.revokedReason).toBe("self");
  });

  it("чужое устройство — 404, и оно остаётся включённым", async () => {
    const alien = await prisma.pushToken.create({
      data: { userId: theirs, token: "fcm-alien-token-0003", platform: "ANDROID" },
    });

    const response = await drop(new Request("http://127.0.0.1"), {
      params: Promise.resolve({ id: alien.id }),
    });

    expect(response.status).toBe(404);
    const row = await prisma.pushToken.findUnique({ where: { id: alien.id } });
    expect(row?.revokedAt).toBeNull();
  });
});
