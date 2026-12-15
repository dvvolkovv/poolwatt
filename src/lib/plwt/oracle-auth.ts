// Кто вправе звонить в служебный API PLWT — поручение 2026-12-15, раздел 5.0.
//
// Звонящий один: оракул команды Trientes, с отдельного сервера, через
// ssh-туннель. Для сайта это обычный запрос на 127.0.0.1:3000, и отличить его
// от запроса из интернета можно ровно одним способом: nginx на каждом
// проксированном запросе ставит `X-Forwarded-For` (и `X-Real-IP`), а оракул
// приходит без них. Поэтому эти заголовки здесь — признак «пришло снаружи»,
// и такой запрос отклоняется раньше, чем смотрят на токен.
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

/** Заголовки, которые на каждом проксированном запросе ставит nginx. */
const PROXY_HEADERS = ["x-forwarded-for", "x-real-ip"] as const;

export function checkOracleRequest(headers: Headers, env: Env = process.env): OracleVerdict {
  // `has`, а не значение: пустой заголовок тоже означает, что прокси был.
  for (const name of PROXY_HEADERS) {
    if (headers.has(name)) {
      return {
        ok: false,
        status: 403,
        error: "The oracle API is reachable from 127.0.0.1 only",
      };
    }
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
