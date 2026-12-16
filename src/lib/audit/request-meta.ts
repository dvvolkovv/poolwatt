// Адрес и user-agent текущего запроса там, где запроса в руках нет: серверное
// действие, колбэк Auth.js, служба, которую зовут и из скрипта.
//
// `next/headers` берётся динамическим импортом внутри try: вне запроса
// (воркер, скрипт, тест) `headers()` бросает, и тогда ответ — «адреса нет», а
// не упавшая запись в журнал.

import { requestMeta, type RequestMeta } from "./client-address";

export async function currentRequestMeta(): Promise<RequestMeta> {
  try {
    const { headers } = await import("next/headers");
    return requestMeta(await headers());
  } catch {
    return { ip: null, userAgent: null };
  }
}
