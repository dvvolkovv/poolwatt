// Транспорт к хабу: один вход на все модули.
//
// Что он делает в обязательном порядке:
//
//   * проверяет гейт — при закрытом гейте разговора с хабом нет вовсе;
//   * пишет в журнал отправленное (`OUT`) и полученное (`IN`), в том числе
//     неудачу. Журнал живёт десять лет, и обмен без следа в нём — это обмен,
//     которого потом не докажешь;
//   * **не повторяет команды ни разу.** Повторённый `AuthorizeRemoteStart`
//     начинает вторую зарядку, и платит за неё водитель. Оборванная команда —
//     это «исход неизвестен», и разбирают его люди. Выгрузки (данные, статусы,
//     цены) повторять можно: они ничего не меняют.

import { assertHubRoamingOpen } from "@/lib/exchange/gates";

import { recordHubMessage } from "../hub-journal";
import { endpointFor, type OicpModule } from "./endpoints";

type Env = Record<string, string | undefined>;

/** Хаб не ответил или ответил не по делу. Для команды это «исход неизвестен». */
export class HubUnreachableError extends Error {}

/** Модули, у которых повтор меняет мир. Повторять их нельзя никогда. */
const NEVER_RETRY: readonly string[] = ["Commands"];

export type HubCall = {
  hubId: string;
  /** Модуль протокола для журнала: Locations, Tariffs, Commands, … */
  module: string;
  action: string;
  endpoint: OicpModule;
  body: unknown;
  correlationId?: string | null;
  partyKey?: string | null;
  retries?: number;
  timeoutMs?: number;
};

export type HubResponse = {
  body: unknown;
  httpStatus: number;
};

export type ClientDeps = {
  fetch?: typeof fetch;
  record?: typeof recordHubMessage;
};

const DEFAULT_TIMEOUT_MS = 30_000;

export async function postToHub(
  call: HubCall,
  env: Env = process.env,
  deps: ClientDeps = {},
): Promise<HubResponse> {
  assertHubRoamingOpen(env);

  const doFetch = deps.fetch ?? fetch;
  const record = deps.record ?? recordHubMessage;
  const url = endpointFor(call.endpoint, env);

  await record(
    {
      hubId: call.hubId,
      direction: "OUT",
      module: call.module,
      action: call.action,
      correlationId: call.correlationId ?? null,
      partyKey: call.partyKey ?? null,
      body: call.body,
    },
    env,
  );

  const attempts = NEVER_RETRY.includes(call.module) ? 1 : 1 + Math.max(0, call.retries ?? 0);
  let lastError: HubUnreachableError | null = null;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), call.timeoutMs ?? DEFAULT_TIMEOUT_MS);

    try {
      const response = await doFetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(call.body ?? {}),
        signal: controller.signal,
      });

      const text = await response.text();
      let parsed: unknown = null;
      let parseError: string | null = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        // Страница ошибки вместо ответа — это отказ, а не пустой ответ: принять
        // её за «ничего не пришло» значит потерять сам факт отказа.
        parseError = "ответ хаба не в JSON";
      }

      const ok = response.ok && !parseError;
      await record(
        {
          hubId: call.hubId,
          direction: "IN",
          module: call.module,
          action: call.action,
          correlationId: call.correlationId ?? null,
          partyKey: call.partyKey ?? null,
          httpStatus: response.status,
          ok,
          error: parseError ?? (response.ok ? null : `хаб ответил ${response.status}`),
          body: parsed ?? text,
        },
        env,
      );

      if (!ok) {
        lastError = new HubUnreachableError(
          parseError ?? `Хаб ответил ${response.status} на ${call.action}`,
        );
        continue;
      }

      return { body: parsed, httpStatus: response.status };
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      await record(
        {
          hubId: call.hubId,
          direction: "IN",
          module: call.module,
          action: call.action,
          correlationId: call.correlationId ?? null,
          partyKey: call.partyKey ?? null,
          ok: false,
          error: reason,
          body: null,
        },
        env,
      );
      lastError = new HubUnreachableError(`Хаб недоступен на ${call.action}: ${reason}`);
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError ?? new HubUnreachableError(`Хаб не ответил на ${call.action}`);
}
