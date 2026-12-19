// Ход зарядки — модуль Sessions перечня ТЗ. В OICP он приходит четырьмя видами
// `eRoamingChargingNotification`.
//
// Два правила:
//
//   * **денег в уведомлениях нет и брать их оттуда неоткуда.** Текущая
//     стоимость считается нашим движком по объёму; «End» закрывает сеанс, но
//     основание списания — только CDR;
//   * незнакомый вид уведомления известным не притворяется: лучше разобрать
//     его руками, чем двинуть сеанс не туда.

import type { RoamingSessionEvent } from "../session-state";

/** Уведомление, из которого нельзя понять, о чём речь. */
export class NotificationUnusableError extends Error {}

export type ChargingNotification = {
  type: "Start" | "Progress" | "End" | "Error";
  sessionId: string;
  evseId: string;
  productId: string | null;
  /** Событие машины состояний; `null` — состояние не меняется. */
  event: RoamingSessionEvent | null;
  energyKwh: number | null;
  durationSec: number | null;
  errorType: string | null;
  hubAdditionalInfo: string | null;
};

const EVENTS: Readonly<Record<string, RoamingSessionEvent | null>> = {
  Start: "startAccepted",
  // Ход зарядки состояния не меняет: он двигает кВт·ч и стоимость.
  Progress: null,
  // Станция сообщила, что кабель отключён. Деньги двигает CDR, не это.
  End: "cableUnplugged",
  Error: "startRejected",
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function energy(value: unknown, what: string): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new NotificationUnusableError(`${what}: объём не число`);
  }
  if (value < 0) throw new NotificationUnusableError(`${what}: объём отрицательный (${value})`);
  return value;
}

export function readChargingNotification(
  body: Record<string, unknown>,
): ChargingNotification {
  const type = text(body.Type);
  if (!(type in EVENTS)) {
    throw new NotificationUnusableError(`Незнакомый вид уведомления: ${type || "<пусто>"}`);
  }

  const sessionId = text(body.SessionID);
  if (!sessionId) throw new NotificationUnusableError("Уведомление без SessionID");

  const evseId = text(body.EvseID);
  if (!evseId) throw new NotificationUnusableError("Уведомление без EvseID");

  const energyKwh =
    energy(body.ConsumedEnergyProgress, "ход зарядки") ?? energy(body.ConsumedEnergy, "итог");

  // `ChargingDuration` в OICP — миллисекунды.
  const duration = body.ChargingDuration;
  const durationSec =
    typeof duration === "number" && Number.isFinite(duration) && duration >= 0
      ? Math.round(duration / 1000)
      : null;

  return {
    type: type as ChargingNotification["type"],
    sessionId,
    evseId,
    productId: text(body.PartnerProductID) || null,
    event: EVENTS[type],
    energyKwh,
    durationSec,
    errorType: text(body.ErrorType) || null,
    hubAdditionalInfo: text(body.ErrorAdditionalInfo) || null,
  };
}
