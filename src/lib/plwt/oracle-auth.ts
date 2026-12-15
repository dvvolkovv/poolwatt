// Кто вправе звонить в служебный API PLWT — поручение 2026-12-15, раздел 5.0.
//
// Звонящий один: оракул команды Trientes, с отдельного сервера, через
// ssh-туннель. Для сайта это обычный запрос на 127.0.0.1:3000, и отличить его
// от запроса из интернета надо раньше, чем смотреть на токен.
//
// Поручение формулирует правило так: «запрос с заголовком X-Forwarded-For или
// X-Real-IP → 403». Буквально это правило не работает, и это выяснилось на
// живой проверке: `next start` сам дописывает
// `x-forwarded-for ??= socket.remoteAddress` каждому запросу
// (`node_modules/next/dist/server/base-server.js`), поэтому «заголовок есть»
// верно и для оракула, пришедшего на 127.0.0.1 напрямую.
//
// Поэтому проверяется не наличие, а значение, и смысл остаётся тот же: адрес
// в заголовке должен быть петлёй. Подделать это снаружи нельзя: nginx ставит
// `X-Forwarded-For $proxy_add_x_forwarded_for`, то есть к присланному клиентом
// значению всегда дописывается его настоящий адрес, и чистой петли из
// интернета не получается. `X-Real-IP` nginx ставит сам и всегда своим
// `$remote_addr`, а Next его не трогает вовсе.
//
// Сам по себе локальный адрес прав не даёт никаких: второй проверкой идёт
// служебный токен, и без него 401. Токен сайт не хранит — только его sha256;
// сравниваются два хеша по 32 байта, поэтому `timingSafeEqual` всегда
// получает буферы равной длины и не выдаёт длину предъявленного.
//
// Порядок: снаружи → 403; гейт закрыт → 503; токена нет или не тот → 401.
// Гейт раньше токена потому, что при закрытом гейте хранимого хеша может не
// быть вовсе, и сравнивать было бы не с чем.
//
// Ни один другой маршрут сайта этих заголовков не читает и от их отсутствия
// поведения не меняет; это закрыто тестом-сторожем `localhost-trust.test.ts`.

import { createHash, timingSafeEqual } from "node:crypto";
import { plwtHoldsOpen } from "@/lib/exchange/gates";

type Env = Record<string, string | undefined>;

export type OracleVerdict = { ok: true } | { ok: false; status: 403 | 401 | 503; error: string };

/** Заголовки, по которым видно, откуда на самом деле пришёл запрос. */
const PROXY_HEADERS = ["x-forwarded-for", "x-real-ip"] as const;

/** 127.0.0.0/8, ::1 и их IPv4-в-IPv6 вид. */
function isLoopback(address: string): boolean {
  const raw = address.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!raw) return false;
  if (raw === "::1" || raw === "localhost") return true;
  const v4 = raw.startsWith("::ffff:") ? raw.slice("::ffff:".length) : raw;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v4);
}

/** Пришёл ли запрос с самой машины, а не через nginx из интернета. */
export function isLocalRequest(headers: Headers): boolean {
  for (const name of PROXY_HEADERS) {
    const value = headers.get(name);
    if (value === null) continue;
    const addresses = value.split(",").map((a) => a.trim());
    // Заголовок есть, а адреса в нём нет: его собрали руками. Это не петля.
    if (addresses.every((a) => a === "")) return false;
    if (!addresses.every(isLoopback)) return false;
  }
  return true;
}

export function checkOracleRequest(headers: Headers, env: Env = process.env): OracleVerdict {
  if (!isLocalRequest(headers)) {
    return {
      ok: false,
      status: 403,
      error: "The oracle API is reachable from 127.0.0.1 only",
    };
  }

  if (!plwtHoldsOpen(env)) {
    return {
      ok: false,
      status: 503,
      error:
        "Оплата зарядки в PLWT ещё не подключена: нет адреса станции в сети Trientes и служебного токена оракула",
    };
  }

  const presented = headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
  if (!presented || !tokenMatches(presented, env.PLWT_ORACLE_TOKEN_SHA256)) {
    return { ok: false, status: 401, error: "Bad or missing oracle token" };
  }

  return { ok: true };
}

function tokenMatches(presented: string, storedHex: string | undefined): boolean {
  const stored = (storedHex ?? "").trim().toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(stored)) return false;
  const expected = Buffer.from(stored, "hex");
  const actual = createHash("sha256").update(presented, "utf8").digest();
  return timingSafeEqual(actual, expected);
}
