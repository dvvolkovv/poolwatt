// Адрес клиента для журналов — ред. 7 §1.
//
// Только для записи в журнал. Прав этот адрес не даёт никаких и давать не
// должен: решение «пускать или нет» по адресу принимает один-единственный
// файл, `src/lib/plwt/oracle-auth.ts`. Сторож `localhost-trust.test.ts` пускает
// этот файл читать заголовки прокси ровно потому, что здесь их только
// переписывают в строку журнала.
//
// Правило поручения: если сокет — петля (127.0.0.1 или ::1, то есть сам
// nginx), адрес клиента — ПОСЛЕДНИЙ элемент X-Forwarded-For: его дописывает
// nginx через `$proxy_add_x_forwarded_for`, а всё, что левее, прислал сам
// клиент и может быть чем угодно. Если сокет не петля — к нам пришли мимо
// nginx, и заголовку не верим вовсе: пишем адрес сокета.
//
// Сокета Next в обработчик не отдаёт. Но `next start -H 127.0.0.1` (сторож —
// `app-port.test.ts`) означает, что сокет любого запроса к сайту — петля по
// построению, а Next сам дописывает `x-forwarded-for ??= socket.remoteAddress`
// (см. CLAUDE.md, «Known gotchas»). Поэтому `requestClientAddress` и считает
// сокет петлёй; правило целиком живёт в `clientAddress`, и тест проверяет его
// на обоих видах сокета.

const FORWARDED_FOR = "x-forwarded-for";
const USER_AGENT_MAX = 200;

/**
 * 127.0.0.0/8, ::1 и их IPv4-в-IPv6 вид. Не экспортируется (ревью 7b, Б4):
 * «адрес — петля» не должен стать решением о правах где-то ещё; решает только
 * oracle-auth.ts, своей проверкой.
 */
function isLoopback(address: string | null | undefined): boolean {
  const raw = (address ?? "").trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (!raw) return false;
  if (raw === "::1") return true;
  const v4 = raw.startsWith("::ffff:") ? raw.slice("::ffff:".length) : raw;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(v4);
}

/** IPv4-в-IPv6 вид пишется как IPv4: в журнале один адрес — одна строка. */
function normalise(address: string): string {
  const raw = address.trim().replace(/^\[|\]$/g, "");
  return raw.toLowerCase().startsWith("::ffff:") && raw.includes(".")
    ? raw.slice("::ffff:".length)
    : raw;
}

/** Похоже ли на адрес: журнал не место для произвольного текста из заголовка. */
function looksLikeAddress(value: string): boolean {
  return /^[0-9a-fA-F:.]{2,45}$/.test(value) && /[.:]/.test(value);
}

export function clientAddress(args: {
  socketAddress: string | null | undefined;
  forwardedFor: string | null | undefined;
}): string | null {
  const socket = args.socketAddress ? normalise(args.socketAddress) : null;
  if (!isLoopback(socket)) return socket && looksLikeAddress(socket) ? socket : null;

  const last = (args.forwardedFor ?? "").split(",").map((a) => a.trim()).filter(Boolean).pop();
  if (!last) return socket;
  const address = normalise(last);
  return looksLikeAddress(address) ? address : null;
}

/** Адрес клиента запроса к сайту; сокет — петля по построению, см. выше. */
export function requestClientAddress(headers: Headers): string | null {
  return clientAddress({ socketAddress: "127.0.0.1", forwardedFor: headers.get(FORWARDED_FOR) });
}

/** user-agent не длиннее 200 знаков. */
export function requestUserAgent(headers: Headers): string | null {
  const value = headers.get("user-agent");
  return value ? value.slice(0, USER_AGENT_MAX) : null;
}

export type RequestMeta = { ip: string | null; userAgent: string | null };

export function requestMeta(headers: Headers): RequestMeta {
  return { ip: requestClientAddress(headers), userAgent: requestUserAgent(headers) };
}
