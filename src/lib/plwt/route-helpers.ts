// Общая обвязка шести маршрутов оракула — раздел 5 поручения 2026-12-15.
//
// Одна на всех, потому что сторож из `oracle-auth.ts` надо позвать в каждом
// из шести файлов, и пропустить его в одном — ровно та ошибка, после которой
// служебный метод становится публичным. Здесь же живёт перевод отказов
// сервиса в коды ответа: оракулу важен не текст, а повод.

import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import type { ZodType } from "zod";
import { fail, idempotencyKey, idempotent, ok, parseBody } from "@/lib/exchange/api";
import { checkOracleRequest } from "./oracle-auth";
import { PlwtSessionError } from "./hold-service";

/** Звонящий один, поэтому и ключ идемпотентности у него один. */
export const ORACLE_USER_KEY = "plwt-oracle";

/** Отказ сторожа готовым ответом, либо `null` — проходи. */
export function oracleGuard(request: NextRequest): NextResponse | null {
  const verdict = checkOracleRequest(request.headers);
  return verdict.ok ? null : fail(verdict.error, verdict.status);
}

/**
 * Какой код ответа у отказа по существу.
 *
 * 403 — «тебе сюда нельзя» (имитатор выключен или сеанс не имитация);
 * 404 — такого сеанса нет;
 * 409 — состояние сеанса не позволяет (счётчик назад, списание больше
 *       удержанного, сеанс уже не идёт);
 * 400 — всё остальное, то есть ошибка в самом запросе.
 */
const STATUS_BY_CODE: Record<string, number> = {
  "sim-disabled": 403,
  "not-simulated": 403,
  "not-found": 404,
  "not-live": 409,
  "not-active": 409,
  "captured-not-growing": 409,
  "captured-above-hold": 409,
  "meter-not-growing": 409,
  "power-above-connector": 409,
  "settle-above-hold": 409,
  "no-hold": 409,
};

export function plwtError(err: unknown): NextResponse {
  if (err instanceof PlwtSessionError) {
    return fail(err.message, STATUS_BY_CODE[err.code] ?? 400, { reason: err.code });
  }
  console.error("[plwt/internal]", err);
  return fail("Internal error", 500);
}

export interface OraclePostArgs<B, T extends Record<string, unknown>> {
  request: NextRequest;
  /** Имя операции для журнала идемпотентности, без идентификатора сеанса. */
  endpoint: string;
  schema: ZodType<B>;
  run: (body: B) => Promise<{ status: number; data: T }>;
}

/** POST оракула: сторож → разбор тела → ключ идемпотентности → обработчик. */
export async function oraclePost<B, T extends Record<string, unknown>>(
  args: OraclePostArgs<B, T>,
): Promise<NextResponse> {
  const refused = oracleGuard(args.request);
  if (refused) return refused;

  const parsed = await parseBody(args.request, args.schema);
  if ("response" in parsed) return parsed.response;

  try {
    return await idempotent({
      endpoint: args.endpoint,
      key: idempotencyKey(args.request),
      userKey: ORACLE_USER_KEY,
      body: parsed.data,
      run: () => args.run(parsed.data),
    });
  } catch (err) {
    return plwtError(err);
  }
}

/** GET оракула: тот же сторож, без идемпотентности — читать нечего ломать. */
export function oracleGet(
  request: NextRequest,
  run: () => Promise<Record<string, unknown>>,
): Promise<NextResponse> {
  const refused = oracleGuard(request);
  if (refused) return Promise.resolve(refused);
  return run()
    .then((data) => ok(data))
    .catch((err) => plwtError(err));
}
