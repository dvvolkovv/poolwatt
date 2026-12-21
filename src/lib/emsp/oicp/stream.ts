// Потоковая выгрузка от хаба: тело читается по кускам и в память не собирается.
//
// Рядом с `postToHub`, а не внутри него, нарочно: у потока другие правила
// повтора и другая запись в журнал, и смешать их значило бы завести у команды
// путь, по которому её можно повторить.
//
// Три правила этого файла:
//
//   * **Потоком ходят только выгрузки станций.** Модуль `Locations` и ничего
//     больше. Команда, пущенная потоком, получила бы повтор; к тому же у
//     команд и токенов в теле ездят учётные данные, а поток в журнал кладёт
//     хеш полученных байтов — у выгрузки станций секретов в теле нет по
//     устройству протокола, у `Tokens` они есть.
//   * **Повтор — только до первой записи.** Пока ни одна запись не ушла
//     вызывающему, обрыв ничего не изменил: повторяем, выгрузка ничего не
//     меняет на станции. После первой записи часть каталога уже принята, и
//     второй проход не столько повторил бы приём (приём идемпотентен), сколько
//     соврал бы об успехе: уборку после оборванного прогона делать нельзя.
//   * **Строка журнала пишется и об обрыве.** В ней — сколько байтов приняли и
//     хеш принятого: по ним видно, где встало.

import { createHash } from "node:crypto";

import { assertHubRoamingOpen } from "@/lib/exchange/gates";

import { HubUnreachableError, type ClientDeps } from "./client";
import { endpointFor, type OicpModule } from "./endpoints";
import { recordHubMessage } from "../hub-journal";
import { streamJson, type StreamedRecord } from "./json-stream";

type Env = Record<string, string | undefined>;

/**
 * Окно на всю выгрузку. Суточная выгрузка каталога стоит в расписании в 03:50 и
 * обязана кончиться до утреннего часа пик; 30 с, как у обычного вызова, хватило
 * бы только на первые мегабайты.
 */
const STREAM_TIMEOUT_MS = 15 * 60 * 1000;

/** Сколько читать у ответа-отказа: страница ошибки в журнал нужна, но не вся. */
const ERROR_BODY_LIMIT = 8 * 1024;

/** Сколько первых записей кладётся в журнал образцом. */
const DEFAULT_SAMPLE_SIZE = 5;

export type HubStreamCall = {
  hubId: string;
  /** Только выгрузки станций: см. правила наверху файла. */
  module: "Locations";
  action: string;
  endpoint: OicpModule;
  body: unknown;
  /** Отмеченные пути записей — см. `json-stream.ts`. */
  paths: readonly (readonly string[])[];
  onRecord: (record: StreamedRecord) => void | Promise<void>;
  sampleSize?: number;
  retries?: number;
  timeoutMs?: number;
  correlationId?: string | null;
  partyKey?: string | null;
};

export type HubStreamResult = {
  records: number;
  /** Тело без записей: по нему видно форму ответа — был ли нужный ключ вообще. */
  envelope: unknown;
  /** Байты, пришедшие по проводу: точнее длины `JSON.stringify`. */
  bodyBytes: number;
  bodyHash: string;
  httpStatus: number;
};

export async function streamFromHub(
  call: HubStreamCall,
  env: Env = process.env,
  deps: ClientDeps = {},
): Promise<HubStreamResult> {
  assertHubRoamingOpen(env);
  if (call.module !== "Locations") {
    throw new Error(
      `Потоком ходит только модуль Locations, а не ${call.module}: повтор команды начинает вторую зарядку`,
    );
  }

  const doFetch = deps.fetch ?? fetch;
  const record = deps.record ?? recordHubMessage;
  const url = endpointFor(call.endpoint, env);
  const sampleSize = call.sampleSize ?? DEFAULT_SAMPLE_SIZE;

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

  const attempts = 1 + Math.max(0, call.retries ?? 0);
  let lastError: HubUnreachableError | null = null;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), call.timeoutMs ?? STREAM_TIMEOUT_MS);

    const hash = createHash("sha256");
    const sample: unknown[] = [];
    let bytes = 0;
    let emitted = false;

    const reportIn = async (input: {
      ok: boolean;
      error: string | null;
      httpStatus: number | null;
      body: unknown;
    }) =>
      record(
        {
          hubId: call.hubId,
          direction: "IN",
          module: call.module,
          action: call.action,
          correlationId: call.correlationId ?? null,
          partyKey: call.partyKey ?? null,
          httpStatus: input.httpStatus,
          ok: input.ok,
          error: input.error,
          body: input.body,
          rawHash: hash.copy().digest("hex"),
          rawBytes: bytes,
        },
        env,
      );

    try {
      const response = await doFetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(call.body ?? {}),
        signal: controller.signal,
      });

      if (!response.ok) {
        const head = await headOf(response);
        await reportIn({
          ok: false,
          error: `хаб ответил ${response.status}`,
          httpStatus: response.status,
          body: head,
        });
        lastError = new HubUnreachableError(`Хаб ответил ${response.status} на ${call.action}`);
        continue;
      }

      if (!response.body) {
        await reportIn({
          ok: false,
          error: "ответ хаба без тела",
          httpStatus: response.status,
          body: null,
        });
        lastError = new HubUnreachableError(`Хаб ответил без тела на ${call.action}`);
        continue;
      }

      try {
        const result = await streamJson(
          chunksOf(response.body, (chunk) => {
            hash.update(chunk);
            bytes += chunk.byteLength;
          }),
          {
            paths: call.paths,
            onRecord: async (streamed) => {
              emitted = true;
              if (sample.length < sampleSize) sample.push(streamed.value);
              await call.onRecord(streamed);
            },
          },
        );

        await reportIn({
          ok: true,
          error: null,
          httpStatus: response.status,
          body: { envelope: result.envelope, sample, records: result.records },
        });

        return {
          records: result.records,
          envelope: result.envelope,
          bodyBytes: bytes,
          bodyHash: hash.digest("hex"),
          httpStatus: response.status,
        };
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error);
        await reportIn({
          ok: false,
          error: `поток оборван: ${reason}`,
          httpStatus: response.status,
          body: { sample, bytesRead: bytes },
        });

        if (emitted) {
          // Часть выгрузки уже принята. Повтор здесь выдал бы прогон за полный,
          // а после полного идёт уборка снятых станций.
          throw new HubUnreachableError(
            `Выгрузка ${call.action} оборвана после ${bytes} байт: ${reason}`,
          );
        }
        lastError = new HubUnreachableError(`Выгрузка ${call.action} оборвана: ${reason}`);
        continue;
      }
    } catch (error) {
      if (error instanceof HubUnreachableError) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      await reportIn({ ok: false, error: reason, httpStatus: null, body: null });
      lastError = new HubUnreachableError(`Хаб недоступен на ${call.action}: ${reason}`);
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError ?? new HubUnreachableError(`Хаб не ответил на ${call.action}`);
}

/** Куски тела, по дороге посчитанные и захешированные. */
async function* chunksOf(
  body: ReadableStream<Uint8Array>,
  onChunk: (chunk: Uint8Array) => void,
): AsyncGenerator<Uint8Array> {
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      if (!value) continue;
      onChunk(value);
      yield value;
    }
  } finally {
    reader.releaseLock();
  }
}

/** Начало тела отказа — для журнала. Остальное не читаем вовсе. */
async function headOf(response: Response): Promise<string> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const pieces: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < ERROR_BODY_LIMIT) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      pieces.push(value);
      size += value.byteLength;
    }
  } catch {
    // Отказ, у которого и тело оборвалось: код ответа мы уже знаем.
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return Buffer.concat(pieces.map((p) => Buffer.from(p)))
    .toString("utf8")
    .slice(0, ERROR_BODY_LIMIT);
}
