// Ход сессии PLWT по коду, без входа — для кошелька Trientes 1.0.17.
//
// Кошелёк держит код из QR и до первого списания в цепи видит только «Ждём
// станцию». Решение владельца: идущую зарядку он показывает по данным сайта.
// Правда о деньгах остаётся в цепи, здесь — только подсказка хода, поэтому и
// ответ ровно такой, какой согласован с кошельком: статус, Вт·ч, время и
// «имитация». Ни плательщика, ни удержания, ни станции, ни сумм, ни самого кода.
//
// 404 один на всё: «нет такой», «код не той формы» и «гейт закрыт» снаружи
// неотличимы. Предел запросов — в памяти процесса: общего ограничителя у сайта
// нет, Redis служит только шиной §15. При нескольких процессах web предел — на
// процесс.

import { createHash } from "node:crypto";
import { NextResponse } from "next/server";
import { plwtHoldsOpen } from "@/lib/exchange/gates";
import { requestClientAddress } from "@/lib/audit/client-address";
import type { PlwtSessionView } from "./hold-service";
import { readSessionByCode } from "./hold-service";

export const PROGRESS_CODE_RE = /^[0-9A-Za-z_-]{1,64}$/;

export interface PlwtProgress {
  v: 1;
  status: PlwtSessionView["status"];
  deliveredWh: number;
  planWh: number;
  updatedAt: number;
  simulation: boolean;
}

export class ProgressFormatError extends Error {
  readonly field: string;
  constructor(field: string) {
    super(`plwt progress: ${field} не разбирается в целые Вт·ч`);
    this.name = "ProgressFormatError";
    this.field = field;
  }
}

const KWH_RE = /^(\d+)(?:\.(\d{1,3}))?$/;

/**
 * Десятичная строка кВт·ч → целые Вт·ч, без float. `Decimal.toString` режет
 * хвостовые нули («10», «2.5», «0»), поэтому дробная часть — от нуля до трёх
 * знаков. Четвёртый знак — не округляем, а отказываем: это уже не Вт·ч.
 */
export function kwhToWh(value: string, field: string): number {
  const m = KWH_RE.exec(value);
  if (!m) throw new ProgressFormatError(field);
  const wh = BigInt(m[1]) * BigInt(1000) + BigInt((m[2] ?? "").padEnd(3, "0"));
  if (wh > BigInt(Number.MAX_SAFE_INTEGER)) throw new ProgressFormatError(field);
  return Number(wh);
}

/**
 * Время последнего изменения. Своей колонки `updatedAt` у сессии нет, а каждое
 * изменение хода ставит одну из этих отметок: создание, удержание (`startedAt`),
 * показание (`lastMeterAt`), остановка и истечение (`endedAt`).
 */
function lastChangeMs(s: PlwtSessionView): number {
  return Math.max(
    ...[s.createdAt, s.startedAt, s.lastMeterAt, s.endedAt]
      .filter((t): t is string => Boolean(t))
      .map((t) => Date.parse(t)),
  );
}

export function progressView(s: PlwtSessionView): PlwtProgress {
  // Пока удержания нет, плана тоже нет: план — то, что водитель попросил.
  const plan = s.status === "AWAITING_HOLD" ? s.requestedKwh : s.plannedKwh;
  return {
    v: 1,
    status: s.status,
    deliveredWh: kwhToWh(s.deliveredKwh, "deliveredKwh"),
    planWh: kwhToWh(plan, s.status === "AWAITING_HOLD" ? "requestedKwh" : "plannedKwh"),
    updatedAt: lastChangeMs(s),
    simulation: s.simulated,
  };
}

// ── Предел запросов ──────────────────────────────────────────────────────────

export const IP_LIMIT = 30;
export const IP_WINDOW_MS = 60_000;
export const CODE_GAP_MS = 2_000;
/** Больше ключей — чистим просроченные: память процесса не бесконечна. */
const SWEEP_AT = 10_000;

const ipHits = new Map<string, number[]>();
const codeLast = new Map<string, number>();
const refused = { ip: 0, code: 0, since: 0 };

const ipKey = (ip: string) => `plwt-progress:ip:${ip}`;
/** Сам код в ключ не кладём — только его sha256. */
const codeKey = (code: string) =>
  `plwt-progress:code:${createHash("sha256").update(code).digest("hex")}`;

function sweep(now: number) {
  if (ipHits.size > SWEEP_AT) {
    for (const [k, hits] of ipHits) if (hits[hits.length - 1] <= now - IP_WINDOW_MS) ipHits.delete(k);
  }
  if (codeLast.size > SWEEP_AT) {
    for (const [k, at] of codeLast) if (at <= now - CODE_GAP_MS) codeLast.delete(k);
  }
}

/** Секунды до следующей попытки или `null` — проходи. Отказ не считается попыткой. */
function takeIp(ip: string, now: number): number | null {
  const key = ipKey(ip);
  const hits = (ipHits.get(key) ?? []).filter((t) => t > now - IP_WINDOW_MS);
  if (hits.length >= IP_LIMIT) {
    ipHits.set(key, hits);
    return Math.max(1, Math.ceil((hits[0] + IP_WINDOW_MS - now) / 1000));
  }
  hits.push(now);
  ipHits.set(key, hits);
  return null;
}

function takeCode(code: string, now: number): number | null {
  const key = codeKey(code);
  const last = codeLast.get(key);
  if (last !== undefined && now - last < CODE_GAP_MS) {
    return Math.max(1, Math.ceil((last + CODE_GAP_MS - now) / 1000));
  }
  codeLast.set(key, now);
  return null;
}

/** 429 — счётчиком, строка в журнал не чаще раза в минуту, без кода и адреса. */
function countRefusal(kind: "ip" | "code", now: number) {
  refused[kind] += 1;
  if (refused.since === 0) refused.since = now;
  if (now - refused.since >= IP_WINDOW_MS) {
    console.warn(`[plwt/progress] 429 за минуту: по адресу ${refused.ip}, по коду ${refused.code}`);
    refused.ip = 0;
    refused.code = 0;
    refused.since = now;
  }
}

/** Для тестов: что лежит в ограничителе и сколько было отказов. */
export function progressLimiterState() {
  return { keys: [...ipHits.keys(), ...codeLast.keys()], refusedIp: refused.ip, refusedCode: refused.code };
}

export function resetProgressLimiter() {
  ipHits.clear();
  codeLast.clear();
  refused.ip = 0;
  refused.code = 0;
  refused.since = 0;
}

// ── Ответ ────────────────────────────────────────────────────────────────────

const HEADERS = { "Cache-Control": "no-store", "Content-Type": "application/json" };

const respond = (body: unknown, status: number, extra: Record<string, string> = {}) =>
  new NextResponse(JSON.stringify(body), { status, headers: { ...HEADERS, ...extra } });

const NOT_FOUND = { error: "not found" };
const TOO_MANY = { error: "too many requests" };
const INTERNAL = { error: "internal error" };

export async function progressResponse(headers: Headers, code: string): Promise<NextResponse> {
  if (!plwtHoldsOpen()) return respond(NOT_FOUND, 404);

  const now = Date.now();
  sweep(now);
  // Адрес — тот же, что у журнала входов (`client-address.ts`): за своим nginx
  // это последний элемент цепочки прокси. Сюда он идёт только ключом предела.
  const ip = requestClientAddress(headers) ?? "unknown";
  const ipWait = takeIp(ip, now);
  if (ipWait !== null) {
    countRefusal("ip", now);
    return respond(TOO_MANY, 429, { "Retry-After": String(ipWait) });
  }

  if (!PROGRESS_CODE_RE.test(code)) return respond(NOT_FOUND, 404);

  const codeWait = takeCode(code, now);
  if (codeWait !== null) {
    countRefusal("code", now);
    return respond(TOO_MANY, 429, { "Retry-After": String(codeWait) });
  }

  try {
    const session = await readSessionByCode(code);
    if (!session) return respond(NOT_FOUND, 404);
    return respond(progressView(session), 200);
  } catch (err) {
    // Ни кода, ни значения — только какое поле не разобралось.
    if (err instanceof ProgressFormatError) console.error(`[plwt/progress] ${err.field}: больше трёх знаков или не число`);
    else console.error("[plwt/progress] чтение сессии не удалось");
    return respond(INTERNAL, 500);
  }
}
