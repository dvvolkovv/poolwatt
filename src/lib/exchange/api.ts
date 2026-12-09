// Shared plumbing for the /v1 REST surface described in ТЗ §15.
//
// Conventions kept uniform across every route so partner integrations see one
// contract: `{ ok: true, ... }` or `{ ok: false, error, issues? }`, OAuth
// session auth for user endpoints, Bearer asset keys for equipment, and an
// `Idempotency-Key` header on every POST that moves energy or money.

import { NextResponse } from "next/server";
import { headers } from "next/headers";
import type { NextRequest } from "next/server";
import { ZodError, type ZodType } from "zod";
import { auth } from "@/lib/auth";
import { isUserToken, verifyUserToken, type Scope } from "@/lib/api-tokens/token-service";
import { staffNeedsEnrolment } from "@/lib/two-factor/staff-gate";
import { FeatureClosedError } from "./gates";
import {
  IdempotencyConflictError,
  IdempotencyKeyRequiredError,
  runIdempotent,
} from "./idempotency";

export function ok(data: Record<string, unknown>, status = 200) {
  return NextResponse.json({ ok: true, ...data }, { status });
}

export function fail(error: string, status: number, extra?: Record<string, unknown>) {
  return NextResponse.json({ ok: false, error, ...extra }, { status });
}

export const unauthorized = (msg = "Authentication required") => fail(msg, 401);
export const forbidden = (msg = "Not allowed") => fail(msg, 403);
export const notFound = (msg = "Not found") => fail(msg, 404);

export interface SessionUser {
  id: string;
  username: string;
  role: "USER" | "ADMIN";
  /** §15 — права токена; null, когда человек пришёл браузером со своей сессией. */
  scopes?: string[] | null;
}

/**
 * Кто звонит: личный токен §15 или сессия браузера.
 *
 * Токен проверяется первым и, если он есть, решает один: пришедший с токеном
 * получает ровно те права, что в токене, даже если в том же браузере открыта
 * сессия. `scope` — право, без которого этому методу отвечать нельзя; у
 * сессии браузера прав полный набор, потому что это сам человек.
 */
export async function sessionUser(
  options: { scope?: Scope } = {},
): Promise<SessionUser | null> {
  const header = (await headers()).get("authorization") ?? "";
  const match = header.match(/^Bearer\s+(\S+)$/i);
  if (match) {
    const verified = await verifyUserToken(match[1]);
    if (verified) {
      if (options.scope && !verified.scopes.includes(options.scope)) return null;
      return {
        id: verified.userId,
        username: verified.username,
        role: verified.role,
        scopes: verified.scopes,
      };
    }
    // Токен человека, который не прошёл — отозван, просрочен, подделан — это
    // отказ, а не повод посмотреть на cookie: иначе отзыв токена ничего не
    // значил бы в том браузере, где открыта сессия. Ключ оборудования тоже
    // приходит `Bearer`, и он не наш: с ним разбирается метод оборудования.
    if (isUserToken(match[1])) return null;
  }

  const session = await auth();
  if (!session?.user?.id) return null;
  return {
    id: session.user.id,
    username: session.user.username,
    role: session.user.role,
    scopes: null,
  };
}

/**
 * §15 + §47 — работающий в сети: право `staff` и включённый второй фактор.
 *
 * Два условия всегда идут вместе, потому что иначе §47 обходился бы запросом
 * к `/v1`, минуя страницу, которая просит фактор включить. Возвращает либо
 * человека, либо готовый отказ — чтобы в методе это была одна строка, а не
 * пять, которые можно забыть.
 */
export async function staffUser(): Promise<
  { user: SessionUser } | { response: NextResponse }
> {
  const user = await sessionUser({ scope: "staff" });
  if (!user) return { response: unauthorized() };
  if (await staffNeedsEnrolment(user.id)) {
    return { response: fail("second factor required (ТЗ §47)", 403) };
  }
  return { user };
}

/** §15 — the operator-only endpoints (listing decisions, zone parameters). */
export async function operatorUser(): Promise<SessionUser | null> {
  const user = await sessionUser();
  return user?.role === "ADMIN" ? user : null;
}

/** Bearer token from the Authorization header, for equipment API keys. */
export function bearerToken(req: NextRequest): string | null {
  const header = req.headers.get("authorization") ?? "";
  const match = header.match(/^Bearer\s+(\S+)$/i);
  return match ? match[1] : null;
}

/** §15 — "Все POST-запросы с ключом идемпотентности". */
export function idempotencyKey(req: NextRequest): string | null {
  const key = req.headers.get("idempotency-key");
  return key && key.trim().length > 0 ? key.trim().slice(0, 190) : null;
}

/**
 * §15 — run a money- or energy-moving POST under its idempotency key and
 * reply with the stored response when the client asks again.
 *
 * `run` returns the payload rather than a `NextResponse` because the payload
 * is what gets stored for the replay. Domain errors are left to the caller's
 * own `catch`: a failure is not an outcome worth remembering, and the client
 * may retry it with the same key.
 */
export async function idempotent<T extends Record<string, unknown>>(args: {
  endpoint: string;
  key: string | null;
  userKey: string;
  body: unknown;
  run: () => Promise<{ status: number; data: T }>;
}): Promise<NextResponse> {
  try {
    const result = await runIdempotent(args);
    const response = ok(result.data, result.status);
    if (result.replayed) response.headers.set("Idempotency-Replayed", "true");
    return response;
  } catch (err) {
    if (err instanceof IdempotencyKeyRequiredError) return fail(err.message, 400);
    if (err instanceof IdempotencyConflictError) return fail(err.message, 409);
    throw err;
  }
}

export type Parsed<T> = { data: T } | { response: NextResponse };

/** Parse and validate a JSON body, returning a ready response on failure. */
export async function parseBody<T>(req: NextRequest, schema: ZodType<T>): Promise<Parsed<T>> {
  return parseRawBody(await req.text(), schema);
}

/**
 * Same, from text already read off the request. Signed endpoints need the
 * exact bytes for the HMAC (§15), and a body can only be read once.
 */
export function parseRawBody<T>(raw: string, schema: ZodType<T>): Parsed<T> {
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return { response: fail("Body must be JSON", 400) };
  }
  try {
    return { data: schema.parse(body) };
  } catch (err) {
    if (err instanceof ZodError) {
      return { response: fail("Invalid body", 422, { issues: err.issues }) };
    }
    throw err;
  }
}

/**
 * Ошибка кабинета сети — ТЗ §28, §47, O-7.
 *
 * Чужая сеть и несуществующая отвечают одинаково: 404. Так решено в самих
 * сервисах («чужих сетей не существует»), и ответ метода должен совпадать с
 * ответом страницы. Всё остальное — 400 с текстом сервиса.
 */
export function cabinetError(err: unknown): NextResponse {
  if (err instanceof FeatureClosedError) return fail(err.message, 503);
  const message = err instanceof Error ? err.message : String(err);
  const hidden = /not found|not your|no (such|user|role) |somebody else/i.test(message);
  return fail(message.slice(0, 400), hidden ? 404 : 400);
}

/** Map a domain error onto an HTTP response without leaking internals. */
export function domainError(err: unknown): NextResponse {
  if (err instanceof FeatureClosedError) return fail(err.message, 503);
  const message = err instanceof Error ? err.message : String(err);
  const notFoundish = /not found|no .* named|Unknown grid zone/i.test(message);
  return fail(message.slice(0, 400), notFoundish ? 404 : 400);
}
