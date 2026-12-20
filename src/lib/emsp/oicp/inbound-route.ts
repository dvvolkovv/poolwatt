// Общая обвязка трёх входящих маршрутов хаба.
//
// Одна на всех по той же причине, что и у маршрутов оракула PLWT: сторож
// подлинности надо позвать в каждом файле, и пропустить его в одном — ровно та
// ошибка, после которой чужие сеансы начинают двигаться без проверки
// отправителя.
//
// Три правила этого файла:
//
//   * **ключ из адреса в журнал не попадает.** В журнал идут тело, отобранные
//     заголовки и наш разбор случая — но не путь запроса: адрес с тайной в нём
//     превратил бы журнал на десять лет в хранилище этой тайны;
//   * **сбой записи в журнал ответ не меняет.** К этому времени итоговая запись
//     уже лежит в своей таблице своей транзакцией, и терять её из-за журнала
//     нельзя. Сбой уходит в лог процесса;
//   * **неожиданная ошибка — это 500, и это нарочно.** Для хаба 5xx значит
//     «повтори позже», а недоступная база — ровно тот случай, когда повтор
//     уместен. Отказ по существу, наоборот, отвечает 200 (см.
//     `acknowledgement.ts`).

import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

import { recordHubMessage } from "../hub-journal";
import { PRIMARY_HUB_ID } from "../hubs";

import { hubAcknowledgement } from "./acknowledgement";
import { checkHubInboundKey } from "./inbound-auth";
import type { InboundResult } from "./inbound";

/** Заголовки, которые что-то говорят о сообщении. Остальные не наше дело. */
const JOURNALLED_HEADERS = ["content-type", "content-length", "user-agent"] as const;

function headersOf(request: NextRequest): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of JOURNALLED_HEADERS) {
    const value = request.headers.get(name);
    if (value) out[name] = value;
  }
  return out;
}

async function journal(args: {
  request: NextRequest;
  body: unknown;
  result: InboundResult;
  httpStatus: number;
}): Promise<void> {
  try {
    await recordHubMessage({
      hubId: PRIMARY_HUB_ID,
      direction: "IN",
      module: args.result.journal.module,
      action: args.result.journal.action,
      correlationId: args.result.journal.correlationId,
      httpStatus: args.httpStatus,
      ok: args.result.journal.ok,
      error: args.result.journal.error,
      headers: headersOf(args.request),
      body: args.body,
    });
  } catch (error) {
    console.error("[roaming/inbound] журнал сообщений хаба недоступен", error);
  }
}

export async function hubInbound(args: {
  request: NextRequest;
  key: string;
  module: InboundResult["journal"]["module"];
  action: string;
  receive: (raw: Record<string, unknown>) => Promise<InboundResult> | InboundResult;
}): Promise<NextResponse> {
  const verdict = checkHubInboundKey(args.key);
  if (!verdict.ok) {
    // 404 — голым текстом и без подробностей: адрес, о существовании которого
    // никому не сказано, не подтверждает, что он есть.
    if (verdict.status === 404) return new NextResponse("Not found", { status: 404 });
    return NextResponse.json({ error: verdict.error }, { status: 503 });
  }

  const text = await args.request.text();
  let raw: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("тело не объект");
    }
    raw = parsed as Record<string, unknown>;
  } catch (error) {
    const result: InboundResult = {
      body: hubAcknowledgement({
        accepted: false,
        code: "022",
        additionalInfo: "Malformed JSON body",
      }),
      journal: {
        module: args.module,
        action: args.action,
        correlationId: null,
        ok: false,
        error: `тело не разбирается как JSON: ${(error as Error).message}`,
      },
    };
    // В журнал кладётся то, что пришло, срезом: разбирать такой случай без
    // самого тела нечем.
    await journal({ request: args.request, body: { raw: text.slice(0, 4096) }, result, httpStatus: 200 });
    return NextResponse.json(result.body, { status: 200 });
  }

  let result: InboundResult;
  try {
    result = await args.receive(raw);
  } catch (error) {
    console.error("[roaming/inbound] приём не состоялся", error);
    await journal({
      request: args.request,
      body: raw,
      result: {
        body: {},
        journal: {
          module: args.module,
          action: args.action,
          correlationId: typeof raw.SessionID === "string" ? raw.SessionID : null,
          ok: false,
          error: `приём не состоялся: ${(error as Error).message}`,
        },
      },
      httpStatus: 500,
    });
    return NextResponse.json({ error: "Internal error" }, { status: 500 });
  }

  await journal({ request: args.request, body: raw, result, httpStatus: 200 });
  return NextResponse.json(result.body, { status: 200 });
}
