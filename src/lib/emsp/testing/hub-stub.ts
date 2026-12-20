// Подставной узел хаба — задача 1.2.3 этапа 1 единого ТЗ.
//
// Отвечает на все семь адресов OICP телами генератора: по нему меряются
// выгрузки, по нему же репетируются девять сценариев сертификации, пока доступа
// к испытательной среде Hubject нет.
//
// **Как узел подключается — и почему не адресом.** `endpoints.ts` отказывает
// любому узлу, кроме `service.hubject.com` и `service-qa.hubject.com`, и
// требует TLS. Этот сторож защищает контракты водителей и UID карт от опечатки
// в `HUB_OICP_URL`; ослабить его ради пробы нельзя — это ровно тот урок, что
// уже стоил нам `x-forwarded-for`. Поэтому узел подставляется **подменой
// `fetch`**: `postToHub` принимает `deps.fetch`, а адрес при этом строится
// боевым `endpointFor` и указывает на настоящий испытательный узел. Наружу не
// уходит ни один байт, и ни одна строка сторожа не тронута.
//
// Прямое следствие: **узел нельзя включить переменной окружения.** Он
// включается только передачей объекта в параметр — сторож
// `src/lib/ops/roaming-load-harness.test.ts` следит и за этим, и за тем, что
// приложение этот файл не импортирует.

import { OICP_MODULES, type OicpModule, endpointFor } from "../oicp/endpoints";

import {
  type CataloguePlan,
  acknowledgementBody,
  evseDataBatches,
  evsePricingBatches,
  evseStatusBatches,
  pricingProductBody,
} from "./hub-bodies";

type Env = Record<string, string | undefined>;

/** Чем узел отвечает на обращение к модулю. */
export type StubBehaviour =
  | { kind: "ok" }
  /** Отказ протокола: 200 с `Result: false` и кодом. Для хаба это ответ по существу. */
  | { kind: "refusal"; code: string }
  /** Страница ошибки вместо JSON — то, чем отвечает сломанный узел за прокси. */
  | { kind: "garbage" }
  /** Не отвечает вовсе: обрыв по сроку вызывающего. */
  | { kind: "silence" }
  | { kind: "httpError"; status: number };

export type StubOptions = {
  /** Замысел выгрузок: сколько точек, операторов, какая доля порчи. */
  plan?: CataloguePlan;
  behaviour?: Partial<Record<OicpModule, StubBehaviour>>;
};

export type StubAnswer = {
  httpStatus: number;
  body: unknown;
  /** Тело не JSON: узел отвечает строкой. */
  raw?: string;
  /** Узел не отвечает вовсе. */
  silent?: boolean;
};

export type StubExchange = {
  module: OicpModule;
  url: string | null;
  body: unknown;
};

export type HubStub = {
  handle(module: OicpModule, body: unknown, url?: string): StubAnswer;
  readonly exchanges: StubExchange[];
  readonly plan: CataloguePlan;
};

const DEFAULT_PLAN: CataloguePlan = { evses: 10, operators: 2 };

/**
 * Выгрузка в одном ответе. В OICP 2.3 постраничного обхода у `pullEvseData`
 * нет: хаб отвечает всем каталогом сразу, и проба наполнения каталога меряет
 * именно это. Поэтому узел отдаёт первую (и единственную) пачку замысла, а
 * пачками проба режет выгрузку сама, когда меряет разбор.
 */
function wholeBatch(batches: Generator<{ body: unknown }>): unknown {
  const first = batches.next();
  if (first.done) throw new Error("Замысел выгрузки пуст: отвечать нечем");
  return first.value.body;
}

function okBody(module: OicpModule, plan: CataloguePlan, request: unknown): unknown {
  const whole = { ...plan, batchSize: Math.max(1, plan.evses) };
  switch (module) {
    case "pullEvseData":
      return wholeBatch(evseDataBatches(whole));
    case "pullEvseStatus":
      return wholeBatch(evseStatusBatches(whole));
    case "pullPricingProductData":
      return pricingProductBody(whole);
    case "pullEvsePricing":
      return wholeBatch(evsePricingBatches(whole));
    case "authorizeRemoteStart":
    case "authorizeRemoteStop":
      return acknowledgementBody({
        accepted: true,
        sessionId: sessionIdOf(request),
      });
    case "pushAuthenticationData":
      return acknowledgementBody({ accepted: true });
  }
}

function sessionIdOf(request: unknown): string | undefined {
  if (request && typeof request === "object" && "SessionID" in request) {
    const value = (request as { SessionID?: unknown }).SessionID;
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

export function createHubStub(options: StubOptions = {}): HubStub {
  const plan = options.plan ?? DEFAULT_PLAN;
  const exchanges: StubExchange[] = [];

  return {
    plan,
    exchanges,
    handle(module, body, url) {
      exchanges.push({ module, url: url ?? null, body });
      const behaviour = options.behaviour?.[module] ?? { kind: "ok" };

      switch (behaviour.kind) {
        case "ok":
          return { httpStatus: 200, body: okBody(module, plan, body) };
        case "refusal":
          return {
            httpStatus: 200,
            body: acknowledgementBody({
              accepted: false,
              code: behaviour.code,
              sessionId: sessionIdOf(body),
            }),
          };
        case "garbage":
          return { httpStatus: 200, body: null, raw: "<html>502 Bad Gateway</html>" };
        case "httpError":
          return { httpStatus: behaviour.status, body: { error: "hub error" } };
        case "silence":
          return { httpStatus: 0, body: null, silent: true };
      }
    },
  };
}

/** Адрес → модуль, по боевой таблице адресов. Чужой адрес модулем не считается. */
function moduleOf(url: string, env: Env): OicpModule | null {
  for (const candidate of OICP_MODULES) {
    if (endpointFor(candidate, env) === url) return candidate;
  }
  return null;
}

/**
 * `fetch`, отвечающий телами узла. Передаётся в `deps.fetch` у `postToHub` —
 * и только туда: глобальный `fetch` этот файл не подменяет никогда, иначе один
 * забытый узел отвечал бы за весь интернет прогона.
 */
export function stubFetch(stub: HubStub, env: Env = process.env): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const target = moduleOf(url, env);
    if (!target) {
      throw new Error(`Подставной узел: ${url} — не адрес хаба`);
    }

    let body: unknown = null;
    if (typeof init?.body === "string") {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }

    const answer = stub.handle(target, body, url);

    if (answer.silent) {
      // Срок обрыва держит вызывающий: у пробы он свой на каждый модуль, и
      // подставлять ей собственный значило бы мерить чужой порог.
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (!signal) return;
        if (signal.aborted) {
          reject(new DOMException("The operation was aborted.", "AbortError"));
          return;
        }
        signal.addEventListener("abort", () => {
          reject(new DOMException("The operation was aborted.", "AbortError"));
        });
      });
    }

    if (answer.raw !== undefined) {
      return new Response(answer.raw, {
        status: answer.httpStatus,
        headers: { "content-type": "text/html" },
      });
    }

    return new Response(JSON.stringify(answer.body), {
      status: answer.httpStatus,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
}
