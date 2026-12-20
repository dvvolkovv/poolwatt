// Кто вправе стучаться во входящий адрес хаба — задача 1.1.8 этапа 1.
//
// В OICP у входящих вызовов хаба нет ни заголовка авторизации, ни токена в
// теле: подлинность сторон держится на клиентском сертификате mTLS, который
// выдаёт Hubject при онбординге. Сертификата у нас нет, и выдумать его нельзя.
//
// Пока его нет, проверить отправителя можно ровно одним способом, который не
// зависит от чужой настройки, — тайной в самом адресе: его знает только тот,
// кому мы его сказали. Ключ живёт в `HUB_INBOUND_KEY`.
//
// Чего здесь нарочно нет: чтения заголовков `X-SSL-Client-Verify` и
// `X-SSL-Client-S-DN`, которые nginx **мог бы** ставить при mTLS. Правило
// «заголовок есть — значит проверено» верно ровно до тех пор, пока nginx эти
// заголовки ставит сам на обоих `location`; сегодня он их не ставит, и правило
// означало бы, что кто угодно из интернета может назваться хабом, приписав
// себе строку. Тот же урок уже получен на заголовке с адресом клиента —
// см. CLAUDE.md, «Known gotchas», и сторож
// `src/lib/plwt/localhost-trust.test.ts`, который на этот файл и указал.
// Сертификат приходит вместе с договором — тогда же настраивается nginx, и
// тогда же проверка подписи встаёт **второй**, а не вместо ключа.
//
// Два правила ответа:
//
//   * **не тот ключ — 404, а не 401.** Адрес, о существовании которого никому
//     не сказано, не должен подтверждать, что он есть. Ключ не задан вовсе —
//     те же 404: по умолчанию двери нет;
//   * **ключ сверяется раньше гейта.** При закрытом гейте хранимого ключа может
//     не быть вовсе, а чужому стуку и подавно незачем узнавать разницу между
//     «адреса нет» и «адрес есть, но закрыт».

import { createHash, timingSafeEqual } from "node:crypto";

import { hubRoamingOpen } from "@/lib/exchange/gates";

type Env = Record<string, string | undefined>;

export type InboundVerdict = { ok: true } | { ok: false; status: 404 | 503; error: string };

/**
 * Короче этого ключ дверью не считается: тайна в адресе — вся защита, какая
 * есть до mTLS, и подбираемая тайна не защита.
 */
export const HUB_INBOUND_KEY_MIN = 32;

const NOT_FOUND: InboundVerdict = { ok: false, status: 404, error: "Not found" };

/** Сравнение, не выдающее длину предъявленного: два хеша по 32 байта. */
function sameSecret(a: string, b: string): boolean {
  const left = createHash("sha256").update(a).digest();
  const right = createHash("sha256").update(b).digest();
  return timingSafeEqual(left, right);
}

export function checkHubInboundKey(key: string, env: Env = process.env): InboundVerdict {
  const expected = (env.HUB_INBOUND_KEY ?? "").trim();
  if (expected.length < HUB_INBOUND_KEY_MIN) return NOT_FOUND;
  if (!sameSecret(key ?? "", expected)) return NOT_FOUND;

  if (!hubRoamingOpen(env)) {
    return {
      ok: false,
      status: 503,
      error: "Роуминг через хаб не подключён: принимать сообщения не от кого",
    };
  }

  return { ok: true };
}
