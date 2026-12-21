// Отправка уведомления через Firebase Cloud Messaging (HTTP v1).
//
// **Почему Firebase, а не прямой APNs.** Две причины, обе технические:
//
//   * APNs принимает только HTTP/2, которого `fetch` в Node не умеет; пришлось
//     бы вести второй транспорт на `node:http2`, а проверить его до получения
//     ключей нечем;
//   * оболочка приложения — Capacitor, и штатный путь там один: Firebase на
//     обеих платформах, а ключ APNs (p8) загружается **в консоль Firebase**,
//     после чего до Apple уведомление доносит Google.
//
// Отсюда и признание: если ключ APNs в Firebase не загружен, Android работает,
// а iOS — нет, и видно это по ответу `THIRD_PARTY_AUTH_ERROR`, а не по
// молчанию. Устройство при этом живое, и токен не отзывается.
//
// Учётные данные читает только этот файл (сторож — `push-secrets.test.ts`).

import { createSign } from "node:crypto";

type Env = Record<string, string | undefined>;

/** Отправить нечем или провайдер ответил не по делу. */
export class FcmError extends Error {}

export type PushMessage = {
  title: string;
  body: string;
  /** Что открыть по нажатию. Уходит данными, а не текстом. */
  url?: string;
  data?: Record<string, string>;
};

export type FcmResult = {
  ok: boolean;
  /** Провайдер сказал: такого устройства больше нет. Токен пора закрыть. */
  unregistered: boolean;
  error?: string;
};

export type FcmDeps = { fetch?: typeof fetch };

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const TOKEN_TTL_SEC = 3600;
const SEND_TIMEOUT_MS = 10_000;

/**
 * Ответы, означающие «устройства больше нет». Остальное — о нас или о
 * провайдере: таймаут, 503, незагруженный ключ APNs. Отозвать токен по ним
 * значило бы отключить уведомления живому человеку из-за своей же поломки.
 */
const GONE = new Set(["UNREGISTERED", "NOT_FOUND", "INVALID_ARGUMENT"]);

type CachedToken = { value: string; expiresAt: number };
let cached: CachedToken | null = null;

/** Сбросить кеш токена OAuth. Нужен тестам и смене ключей на ходу. */
export function resetFcmTokenCache(): void {
  cached = null;
}

type ServiceAccount = { projectId: string; clientEmail: string; privateKey: string };

function serviceAccountOf(env: Env): ServiceAccount {
  const projectId = env.FCM_PROJECT_ID?.trim() ?? "";
  const clientEmail = env.FCM_CLIENT_EMAIL?.trim() ?? "";
  // В `.env` перевод строки живёт как «\n»: ключ в одну строку PEM не разберёт.
  const privateKey = (env.FCM_PRIVATE_KEY ?? "").replace(/\\n/g, "\n").trim();

  if (!projectId || !clientEmail || !privateKey) {
    throw new FcmError("Сервисный аккаунт Firebase не задан: отправлять нечем");
  }
  return { projectId, clientEmail, privateKey };
}

function base64url(value: Buffer | string): string {
  return Buffer.from(value).toString("base64url");
}

/** JWT сервисного аккаунта: им Google меняет ключ на часовой токен доступа. */
function assertionFor(account: ServiceAccount, now: number): string {
  const head = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claims = base64url(
    JSON.stringify({
      iss: account.clientEmail,
      scope: SCOPE,
      aud: TOKEN_URL,
      iat: now,
      exp: now + TOKEN_TTL_SEC,
    }),
  );

  const signer = createSign("RSA-SHA256");
  signer.update(`${head}.${claims}`);
  const signature = base64url(signer.sign(account.privateKey));

  return `${head}.${claims}.${signature}`;
}

async function accessToken(env: Env, deps: FcmDeps): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  if (cached && cached.expiresAt > now) return cached.value;

  const account = serviceAccountOf(env);
  const doFetch = deps.fetch ?? fetch;

  const response = await doFetch(TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: assertionFor(account, now),
    }).toString(),
  });

  if (!response.ok) {
    throw new FcmError(`Firebase не выдал токен доступа: ${response.status}`);
  }

  const payload = (await response.json().catch(() => null)) as
    | { access_token?: string; expires_in?: number }
    | null;
  if (!payload?.access_token) {
    throw new FcmError("Ответ Firebase без токена доступа");
  }

  // Минута запаса: токен, истёкший в полёте, стоил бы отправки.
  cached = {
    value: payload.access_token,
    expiresAt: now + Math.max(0, (payload.expires_in ?? TOKEN_TTL_SEC) - 60),
  };
  return cached.value;
}

export async function fcmSend(
  token: string,
  message: PushMessage,
  env: Env = process.env,
  deps: FcmDeps = {},
): Promise<FcmResult> {
  const account = serviceAccountOf(env);
  const bearer = await accessToken(env, deps);
  const doFetch = deps.fetch ?? fetch;

  const data: Record<string, string> = { ...(message.data ?? {}) };
  if (message.url) data.url = message.url;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SEND_TIMEOUT_MS);

  try {
    const response = await doFetch(
      `https://fcm.googleapis.com/v1/projects/${account.projectId}/messages:send`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
        body: JSON.stringify({
          message: {
            token,
            notification: { title: message.title, body: message.body },
            data,
          },
        }),
        signal: controller.signal,
      },
    );

    if (response.ok) return { ok: true, unregistered: false };

    const payload = (await response.json().catch(() => null)) as
      | { error?: { status?: string; message?: string } }
      | null;
    const status = payload?.error?.status ?? String(response.status);
    const reason = payload?.error?.message ?? `Firebase ответил ${response.status}`;

    return { ok: false, unregistered: GONE.has(status), error: `${status}: ${reason}` };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { ok: false, unregistered: false, error: reason };
  } finally {
    clearTimeout(timer);
  }
}
