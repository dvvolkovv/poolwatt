// Обмен с Firebase: подпись сервисного аккаунта, токен OAuth и форма отправки.
//
// Сети здесь нет ни одного вызова — `fetch` подставной, как у транспорта хаба.
// Ключ в тестах настоящий по форме (RSA), но сгенерирован тут же: подпись
// обязана проверяться, иначе тест проверяет только строку.

import { createVerify, generateKeyPairSync } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

import { FcmError, fcmSend, resetFcmTokenCache } from "./fcm";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

const ENV = {
  FCM_PROJECT_ID: "poolwatt-test",
  FCM_CLIENT_EMAIL: "sender@poolwatt-test.iam.gserviceaccount.com",
  FCM_PRIVATE_KEY: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
};

function tokenResponse(expiresIn = 3600) {
  return new Response(JSON.stringify({ access_token: "ya29.oauth", expires_in: expiresIn }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function sendResponse(name = "projects/poolwatt-test/messages/1") {
  return new Response(JSON.stringify({ name }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

const MESSAGE = { title: "Авария", body: "Инвертор молчит", url: "https://poolwatt.com/ru/app" };

describe("fcmSend", () => {
  it("берёт токен OAuth и шлёт сообщение на адрес проекта", async () => {
    resetFcmTokenCache();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(tokenResponse())
      .mockResolvedValueOnce(sendResponse());

    const out = await fcmSend("device-token", MESSAGE, ENV, { fetch: fetchMock });

    expect(out).toMatchObject({ ok: true });
    const [tokenUrl] = fetchMock.mock.calls[0];
    expect(String(tokenUrl)).toBe("https://oauth2.googleapis.com/token");

    const [sendUrl, init] = fetchMock.mock.calls[1];
    expect(String(sendUrl)).toBe(
      "https://fcm.googleapis.com/v1/projects/poolwatt-test/messages:send",
    );
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer ya29.oauth");

    const body = JSON.parse(init.body as string);
    expect(body.message.token).toBe("device-token");
    expect(body.message.notification).toEqual({ title: "Авария", body: "Инвертор молчит" });
    // Адрес уходит данными, а не в тексте: по нажатию приложение открывает его.
    expect(body.message.data.url).toBe("https://poolwatt.com/ru/app");
  });

  it("подписывает запрос токена ключом сервисного аккаунта", async () => {
    resetFcmTokenCache();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(tokenResponse())
      .mockResolvedValueOnce(sendResponse());

    await fcmSend("device-token", MESSAGE, ENV, { fetch: fetchMock });

    const [, init] = fetchMock.mock.calls[0];
    const form = new URLSearchParams(init.body as string);
    expect(form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:jwt-bearer");

    const jwt = form.get("assertion") ?? "";
    const [head, payload, signature] = jwt.split(".");
    expect(JSON.parse(Buffer.from(head, "base64url").toString())).toEqual({
      alg: "RS256",
      typ: "JWT",
    });

    const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
    expect(claims).toMatchObject({
      iss: ENV.FCM_CLIENT_EMAIL,
      scope: "https://www.googleapis.com/auth/firebase.messaging",
      aud: "https://oauth2.googleapis.com/token",
    });
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(3600);

    const verifier = createVerify("RSA-SHA256");
    verifier.update(`${head}.${payload}`);
    expect(verifier.verify(publicKey, Buffer.from(signature, "base64url"))).toBe(true);
  });

  it("токен OAuth берётся один раз на несколько отправок", async () => {
    resetFcmTokenCache();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(tokenResponse())
      .mockResolvedValue(sendResponse());

    await fcmSend("a", MESSAGE, ENV, { fetch: fetchMock });
    await fcmSend("b", MESSAGE, ENV, { fetch: fetchMock });

    const tokenCalls = fetchMock.mock.calls.filter(
      ([url]) => String(url) === "https://oauth2.googleapis.com/token",
    );
    expect(tokenCalls).toHaveLength(1);
  });

  it("истёкший токен OAuth берётся заново", async () => {
    resetFcmTokenCache();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(tokenResponse(1))
      .mockResolvedValueOnce(sendResponse())
      .mockResolvedValueOnce(tokenResponse())
      .mockResolvedValueOnce(sendResponse());

    await fcmSend("a", MESSAGE, ENV, { fetch: fetchMock });
    await fcmSend("b", MESSAGE, ENV, { fetch: fetchMock });

    const tokenCalls = fetchMock.mock.calls.filter(
      ([url]) => String(url) === "https://oauth2.googleapis.com/token",
    );
    expect(tokenCalls).toHaveLength(2);
  });

  it("устройства больше нет — это сказано отдельно от прочих отказов", async () => {
    resetFcmTokenCache();
    const fetchMock = vi.fn().mockResolvedValueOnce(tokenResponse()).mockResolvedValueOnce(
      new Response(
        JSON.stringify({ error: { status: "NOT_FOUND", message: "Requested entity was not found." } }),
        { status: 404 },
      ),
    );

    const out = await fcmSend("gone", MESSAGE, ENV, { fetch: fetchMock });

    expect(out).toMatchObject({ ok: false, unregistered: true });
  });

  it("ключ APNs не загружен в Firebase — отказ, но токен живой", async () => {
    // Без ключа APNs в консоли Firebase iOS не получает ничего, и узнаётся это
    // по ответу, а не по молчанию: устройство цело, цепочка — нет.
    resetFcmTokenCache();
    const fetchMock = vi.fn().mockResolvedValueOnce(tokenResponse()).mockResolvedValueOnce(
      new Response(
        JSON.stringify({ error: { status: "THIRD_PARTY_AUTH_ERROR", message: "Auth error from APNS" } }),
        { status: 401 },
      ),
    );

    const out = await fcmSend("ios-token", MESSAGE, ENV, { fetch: fetchMock });

    expect(out.ok).toBe(false);
    expect(out.unregistered).toBe(false);
    expect(out.error).toMatch(/APNS/);
  });

  it("без сервисного аккаунта не ходит никуда", async () => {
    resetFcmTokenCache();
    const fetchMock = vi.fn();

    await expect(fcmSend("t", MESSAGE, {}, { fetch: fetchMock })).rejects.toBeInstanceOf(FcmError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("Firebase не выдал токен OAuth — это отказ, а не пустая отправка", async () => {
    resetFcmTokenCache();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response("no", { status: 400 }));

    await expect(fcmSend("t", MESSAGE, ENV, { fetch: fetchMock })).rejects.toBeInstanceOf(FcmError);
  });
});
