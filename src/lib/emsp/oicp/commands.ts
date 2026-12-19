// Команды станции через хаб и чтение ответа.
//
// `eRoamingAcknowledgement` с `Result: true` означает ровно одно: команду принял
// хаб. Зарядка при этом ещё не началась — о старте говорит уведомление станции
// или пришедший CDR. Поэтому ответ отдаётся с полем `charging: false`: пока
// станция не ответила, сеанс стоит в `STARTING`, и водителю показывается
// ожидание, а не «зарядка идёт».

import type { OicpAcknowledgement } from "./types";

/** ID провайдера мобильности в форме OICP: `SK-PWT`. */
const PROVIDER_RE = /^[A-Z]{2}-[A-Z0-9]{3}$/;

export type RemoteStartArgs = {
  providerId: string;
  evseId: string;
  /** Наш UUID сеанса: по нему придут и ход зарядки, и итог. */
  sessionId: string;
  /** Контракт водителя (EvcoID). */
  evcoId: string;
  productId?: string;
  partnerSessionId?: string;
};

function required(value: string | undefined, what: string): string {
  const text = (value ?? "").trim();
  if (!text) throw new Error(`Команда хабу без ${what} не отправляется`);
  return text;
}

function provider(providerId: string): string {
  const id = required(providerId, "ID провайдера").toUpperCase();
  if (!PROVIDER_RE.test(id)) {
    throw new Error(
      `ID провайдера ${id} не в форме OICP «СТ-ТРИ»: команда ушла бы от чужого имени`,
    );
  }
  return id;
}

export function buildRemoteStart(args: RemoteStartArgs): Record<string, unknown> {
  const body: Record<string, unknown> = {
    ProviderID: provider(args.providerId),
    EvseID: required(args.evseId, "точки"),
    SessionID: required(args.sessionId, "номера сеанса"),
    Identification: {
      RemoteIdentification: { EvcoID: required(args.evcoId, "контракта водителя") },
    },
  };
  if (args.productId?.trim()) body.PartnerProductID = args.productId.trim();
  if (args.partnerSessionId?.trim()) body.EMPPartnerSessionID = args.partnerSessionId.trim();
  return body;
}

export function buildRemoteStop(args: {
  providerId: string;
  evseId: string;
  sessionId: string;
  partnerSessionId?: string;
}): Record<string, unknown> {
  const body: Record<string, unknown> = {
    ProviderID: provider(args.providerId),
    EvseID: required(args.evseId, "точки"),
    // Стоп без номера сеанса остановил бы чужую зарядку.
    SessionID: required(args.sessionId, "номера сеанса"),
  };
  if (args.partnerSessionId?.trim()) body.EMPPartnerSessionID = args.partnerSessionId.trim();
  return body;
}

/**
 * Коды отказа, смысл которых мы знаем. Чужому коду смысла не придумываем:
 * причина становится «отказ хаба, код N», а пояснение хаба идёт как есть.
 */
const CODES: Readonly<Record<string, string>> = {
  "000": "принято",
  "001": "ошибка в системе хаба",
  "002": "ошибка базы хаба",
  "009": "хаб не принял данные запроса",
  "017": "нет прав на этот запрос",
  "018": "точка названа неверно (несогласованный EvseID)",
  "019": "контракт водителя назван неверно (несогласованный EvcoID)",
  "021": "ошибка на стороне хаба",
  "022": "ошибка в данных запроса",
  "102": "карта водителя хабу неизвестна",
  "200": "станция недоступна",
  "201": "точка уже забронирована",
  "202": "точка уже занята",
  "203": "такой точки хаб не знает",
  "210": "нет действующего контракта у водителя",
};

export type AcknowledgementResult = {
  /** Команду принял хаб. */
  accepted: boolean;
  /** Зарядка началась. По одному лишь ответу хаба — никогда. */
  charging: false;
  code: string;
  reason: string;
  hubDescription: string | null;
  hubAdditionalInfo: string | null;
  sessionId: string | null;
};

export function readAcknowledgement(body: OicpAcknowledgement): AcknowledgementResult {
  const code = (body.StatusCode?.Code ?? "").trim();
  const known = CODES[code];
  // Молчание — не согласие: ответ без `Result: true` считается отказом, и холд
  // по нему отпускается.
  const accepted = body.Result === true;

  return {
    accepted,
    charging: false,
    code,
    reason: accepted
      ? "команда принята хабом"
      : known ?? `отказ хаба, код ${code || "<без кода>"}`,
    hubDescription: (body.StatusCode?.Description ?? "").trim() || null,
    hubAdditionalInfo: (body.StatusCode?.AdditionalInfo ?? "").trim() || null,
    sessionId: (body.SessionID ?? "").trim() || null,
  };
}
