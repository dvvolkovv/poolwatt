// Токены водителей для хаба: `eRoamingPushAuthenticationData`.
//
// Контракт (EvcoID) строится слитной формой `<СТ><ТРИ><9 знаков>`, которую OICP
// принимает без контрольного знака. Дефисная форма требует контрольного знака
// по ISO 15118, и посчитать его «на глазок» значит получить отказ на каждом
// токене — поэтому слитная.
//
// Девять знаков — выжимка из id учётки в алфавите без похожих букв (нет I, O,
// Q и нуля рядом с буквой O): контракт читают вслух по телефону в поддержке.

import { createHash } from "node:crypto";

const PROVIDER_RE = /^[A-Z]{2}-[A-Z0-9]{3}$/;
/** Без I, O и Q — их путают при чтении вслух. */
const ALPHABET = "0123456789ABCDEFGHJKLMNPRSTUVWXYZ";
const CONTRACT_LENGTH = 9;

export type TokenInput =
  | { kind: "app"; userId: string }
  | { kind: "rfid"; uid: string };

export type ActionType = "fullLoad" | "update" | "insert" | "delete";

const ACTIONS: readonly ActionType[] = ["fullLoad", "update", "insert", "delete"];

function provider(providerId: string): string {
  const id = (providerId ?? "").trim().toUpperCase();
  if (!PROVIDER_RE.test(id)) {
    throw new Error(`ID провайдера ${id || "<пусто>"} не в форме OICP «СТ-ТРИ»`);
  }
  return id;
}

/** Контракт водителя: один и тот же на одну учётку, разный на разные. */
export function evcoIdFor(userId: string, providerId: string): string {
  const id = provider(providerId).replace("-", "");
  const user = (userId ?? "").trim();
  if (!user) throw new Error("Контракт без учётки не строится");

  const digest = createHash("sha256").update(`${id}|${user}`).digest();
  let contract = "";
  for (let i = 0; i < CONTRACT_LENGTH; i += 1) {
    contract += ALPHABET[digest[i] % ALPHABET.length];
  }
  return `${id}${contract}`;
}

/** UID карты: верхний регистр, без разделителей, целое число байтов. */
export function normalizeRfidUid(uid: string): string {
  const cleaned = (uid ?? "").replace(/[\s:-]/g, "").toUpperCase();
  if (!/^[0-9A-F]+$/.test(cleaned) || cleaned.length % 2 !== 0) {
    throw new Error(`UID карты не похож на UID: ${uid}`);
  }
  return cleaned;
}

export function buildPushAuthenticationData(args: {
  providerId: string;
  actionType: ActionType;
  tokens: readonly TokenInput[];
}): Record<string, unknown> {
  const providerId = provider(args.providerId);
  if (!ACTIONS.includes(args.actionType)) {
    throw new Error(`Незнакомое действие с токенами: ${String(args.actionType)}`);
  }
  if (args.tokens.length === 0) {
    // Пустой `fullLoad` снял бы у хаба все наши токены разом, и ни один
    // водитель не смог бы начать зарядку картой.
    throw new Error("Выгрузка токенов пуста: отправлять нечего");
  }

  return {
    ActionType: args.actionType,
    ProviderAuthenticationData: {
      ProviderID: providerId,
      AuthenticationDataRecord: args.tokens.map((token) =>
        token.kind === "app"
          ? { Identification: { RemoteIdentification: { EvcoID: evcoIdFor(token.userId, providerId) } } }
          : { Identification: { RFIDMifareFamilyIdentification: { UID: normalizeRfidUid(token.uid) } } },
      ),
    },
  };
}
