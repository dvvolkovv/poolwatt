// Чем отвечает входящий адрес — `eRoamingAcknowledgement` и
// `eRoamingAuthorizationStart`.
//
// Главное правило этого файла: **отказ разбора — это 200, а не 400.** Для хаба
// 4xx и 5xx значат «у них сломалось»: он повторит, и будет повторять.
// `Result: false` со `StatusCode` значит «мы поняли сообщение и не берём его» —
// ответ по существу, который хаб кладёт в свой разбор.
//
// Коды берутся только те, что согласованы таблицей
// `docs/integration/oicp-module-spec.md`. Чужому коду смысла не придумываем:
// различие причин несёт `AdditionalInfo`, а не выдуманный номер.

/** Согласованная таблица кодов: номер → описание, которое читает хаб. */
export const HUB_STATUS_CODES = {
  "000": "Success",
  "019": "Inconsistent EvcoID",
  "022": "Data error in request",
  "102": "RFID Authentication failed - invalid UID",
  "210": "No valid contract",
} as const;

export type HubStatusCode = keyof typeof HUB_STATUS_CODES;

type StatusCodeBody = {
  Code: HubStatusCode;
  Description: string;
  AdditionalInfo?: string;
};

function statusCode(code: HubStatusCode, additionalInfo?: string | null): StatusCodeBody {
  const body: StatusCodeBody = { Code: code, Description: HUB_STATUS_CODES[code] };
  if (additionalInfo) body.AdditionalInfo = additionalInfo;
  return body;
}

export function hubAcknowledgement(args: {
  accepted: boolean;
  code?: HubStatusCode;
  additionalInfo?: string | null;
  sessionId?: string | null;
}): Record<string, unknown> {
  const body: Record<string, unknown> = {
    Result: args.accepted,
    StatusCode: statusCode(args.code ?? "000", args.additionalInfo),
  };
  // Ключа без значения в конверте не бывает: хаб читает его как «сеанс назван».
  if (args.sessionId) body.SessionID = args.sessionId;
  return body;
}

export function authorizationStart(args: {
  authorized: boolean;
  sessionId: string;
  providerId: string;
  code?: HubStatusCode;
  additionalInfo?: string | null;
}): Record<string, unknown> {
  return {
    SessionID: args.sessionId,
    ProviderID: args.providerId,
    AuthorizationStatus: args.authorized ? "Authorized" : "NotAuthorized",
    StatusCode: statusCode(args.code ?? "000", args.additionalInfo),
  };
}
