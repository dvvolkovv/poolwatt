// Журнал сообщений хаба — требование шлюза из этапа 1 единого ТЗ: «журнал всех
// сообщений с хранением не менее 10 лет».
//
// Два правила, которые важнее самой записи:
//
//   * **Учётные данные затираются.** При обмене `Credentials` токен хаба
//     приходит прямо в теле, а в модуле `Tokens` ездит UID карты водителя.
//     Журнал на десять лет не должен стать хранилищем секретов на десять лет.
//   * **Пачечная выгрузка не кладётся целиком.** Суточная синхронизация
//     станций — мегабайты; у большого тела сохраняется срез, количество и
//     `sha256` полного (уже затёртого) тела. Это журнал сообщений, а не второй
//     каталог: подтвердить «пришло именно это» хватает хеша.

import { createHash } from "node:crypto";
import type { HubMessage, Prisma, PrismaClient } from "@prisma/client";

import { assertHubRoamingOpen } from "@/lib/exchange/gates";
import { prisma } from "@/lib/prisma";

type Db = PrismaClient | Prisma.TransactionClient;
type Env = Record<string, string | undefined>;

/** ТЗ: «хранение не менее 10 лет». */
export const HUB_MESSAGE_RETENTION_YEARS = 10;

/** Выше этого порога тело кладётся срезом. */
export const HUB_MESSAGE_MAX_BYTES = 64 * 1024;

export const REDACTED = "[redacted]";

/**
 * Имена, под которыми ездят учётные данные. Сверяется приведённое имя —
 * строчными и без разделителей, поэтому `api-key`, `API_KEY` и `apiKey` — одно
 * и то же имя. Сверяется только **имя**: значение «Bearer» под именем `note`
 * остаётся как есть, иначе журнал потеряет дело сообщения.
 */
const SECRET_KEYS = new Set([
  "auth",
  "authorization",
  "token",
  "tokens",
  "accesstoken",
  "refreshtoken",
  "idtoken",
  "sessiontoken",
  "bearertoken",
  "secret",
  "clientsecret",
  "apikey",
  "xapikey",
  "password",
  "passwd",
  "passphrase",
  "credential",
  "credentials",
  "privatekey",
  "signature",
  "uid",
]);

function normaliseKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Копия значения, в которой значения секретных имён заменены на `[redacted]`. */
export function redactSecrets(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redactSecrets);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
      out[key] = SECRET_KEYS.has(normaliseKey(key)) ? REDACTED : redactSecrets(inner);
    }
    return out;
  }
  return value;
}

export type CapturedPayload = {
  payload: unknown;
  truncated: boolean;
  /** sha256 затёртого тела: по исходному считать нельзя — хеш сам выдал бы секрет. */
  bodyHash: string;
  bodyBytes: number;
};

/** Что именно легло в журнал: тело целиком или его срез. */
export function capturePayload(value: unknown): CapturedPayload {
  const redacted = redactSecrets(value);
  const text = JSON.stringify(redacted ?? null);
  const bodyBytes = Buffer.byteLength(text, "utf8");
  const bodyHash = createHash("sha256").update(text).digest("hex");

  if (bodyBytes <= HUB_MESSAGE_MAX_BYTES) {
    return { payload: redacted ?? null, truncated: false, bodyHash, bodyBytes };
  }

  return {
    payload: sliceBody(redacted, bodyBytes),
    truncated: true,
    bodyHash,
    bodyBytes,
  };
}

/**
 * Срез большого тела. У пачечной выгрузки тело — объект с одним длинным
 * списком (`records`, `EVSEData`, `cdrs`), поэтому берутся первые его записи:
 * по ним видно, что именно пришло. Если длинного списка нет вовсе, кладётся
 * начало текста — так хотя бы видна форма сообщения.
 */
function sliceBody(redacted: unknown, bodyBytes: number): unknown {
  const budget = HUB_MESSAGE_MAX_BYTES;

  if (redacted && typeof redacted === "object" && !Array.isArray(redacted)) {
    const entries = Object.entries(redacted as Record<string, unknown>);
    const longest = entries
      .filter(([, v]) => Array.isArray(v))
      .sort((a, b) => (b[1] as unknown[]).length - (a[1] as unknown[]).length)[0];

    if (longest) {
      const [field, items] = longest as [string, unknown[]];
      const kept = keepThatFit(items, budget);
      return {
        ...Object.fromEntries(entries.filter(([key]) => key !== field)),
        [field]: kept,
        truncated: {
          field,
          itemsTotal: items.length,
          itemsKept: kept.length,
          bodyBytes,
        },
      };
    }
  }

  if (Array.isArray(redacted)) {
    const kept = keepThatFit(redacted, budget);
    return {
      items: kept,
      truncated: { field: "", itemsTotal: redacted.length, itemsKept: kept.length, bodyBytes },
    };
  }

  return {
    head: JSON.stringify(redacted ?? null).slice(0, budget),
    truncated: { field: "", itemsTotal: 0, itemsKept: 0, bodyBytes },
  };
}

function keepThatFit(items: readonly unknown[], budget: number): unknown[] {
  const kept: unknown[] = [];
  let used = 0;
  for (const item of items) {
    const size = Buffer.byteLength(JSON.stringify(item ?? null), "utf8") + 1;
    if (used + size > budget) break;
    kept.push(item);
    used += size;
  }
  return kept;
}

export type HubMessageInput = {
  hubId: string;
  direction: "IN" | "OUT";
  /** Модуль протокола: Locations, Tariffs, Sessions, CDRs, Commands, … */
  module: string;
  action: string;
  /** `session_id`, `cdr_id` или наш идентификатор запроса. */
  correlationId?: string | null;
  partyKey?: string | null;
  httpStatus?: number | null;
  ok?: boolean;
  error?: string | null;
  headers?: unknown;
  body: unknown;
  /**
   * Тело целиком не держали: выгрузка читалась потоком. Тогда `bodyHash` —
   * sha256 **полученных байтов**, а не затёртого тела, и это единственное
   * исключение из правила «хеш считается по затёртому». Затирать поток нечем:
   * решение о секретности принимается по имени поля, а поле целиком видно
   * только собрав тело. Поэтому поток разрешён одному модулю `Locations`, у
   * которого секретов в теле нет по устройству протокола (сторож —
   * `oicp/stream.ts`), а `body` при этом всё равно проходит затирание.
   */
  rawHash?: string;
  rawBytes?: number;
};

export function retainUntilFor(receivedAt: Date): Date {
  const until = new Date(receivedAt);
  until.setUTCFullYear(until.getUTCFullYear() + HUB_MESSAGE_RETENTION_YEARS);
  return until;
}

/**
 * Записать сообщение. Гейт проверяется здесь же: при закрытом гейте разговора с
 * хабом нет вовсе, значит и записывать нечего — строка в журнале означала бы,
 * что шлюз куда-то сходил.
 */
export async function recordHubMessage(
  input: HubMessageInput,
  env: Env = process.env,
  db: Db = prisma,
): Promise<HubMessage> {
  assertHubRoamingOpen(env);

  const captured = capturePayload({
    headers: input.headers ?? null,
    body: input.body ?? null,
  });
  const receivedAt = new Date();

  return db.hubMessage.create({
    data: {
      hubId: input.hubId,
      direction: input.direction,
      module: input.module,
      action: input.action,
      correlationId: input.correlationId ?? null,
      partyKey: input.partyKey ?? null,
      httpStatus: input.httpStatus ?? null,
      ok: input.ok ?? true,
      error: input.error ?? null,
      payload: captured.payload as Prisma.InputJsonValue,
      // Поток всегда «срез»: в `payload` лежит конверт и образец записей, а не
      // тело. Иначе строка журнала обещала бы тело, которого в ней нет.
      truncated: captured.truncated || input.rawHash !== undefined,
      bodyHash: input.rawHash ?? captured.bodyHash,
      bodyBytes: input.rawBytes ?? captured.bodyBytes,
      receivedAt,
      retainUntil: retainUntilFor(receivedAt),
    },
  });
}
