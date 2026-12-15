// Код сессии PLWT, её ссылка в сети Trientes и QR для кошелька водителя.
// Поручение команды Trientes от 2026-12-15, раздел 2.
//
// Три вещи, у которых нет права разойтись с сетью ни на знак:
//
//   * код — 16 случайных знаков, одноразовый. Он уезжает в QR, и по нему же
//     водитель потом открывает свой чек, поэтому угадываться он не должен;
//   * sessionRef — blake2b-256 от ASCII строки `plwt:1:<код>`. Этим числом
//     кошелёк водителя помечает удержание, и по нему же оракул находит
//     сессию. Векторы команды Trientes закрыты тестом;
//   * QR — ровно четыре параметра в ровно этом порядке. Кошелёк отклоняет
//     код с неизвестными параметрами, поэтому собирается он руками, а не
//     `URLSearchParams`: та отсортирует и заэкранирует по-своему.

import { randomInt } from "node:crypto";
import { blake2b } from "@noble/hashes/blake2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

/** Экземпляр ваучера PLWT в сети Trientes. */
export const PLWT_INSTANCE = 1;

/** 1 PLWT = 1 кВт·ч = 1000 единиц (вопрос 10 §11 спеки от 4.12, решён 15.12). */
export const UNITS_PER_KWH = 1000;

export const SESSION_CODE_LENGTH = 16;

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** Одноразовый код сессии: 16 знаков `[A-Za-z0-9]`. */
export function newSessionCode(): string {
  let code = "";
  for (let i = 0; i < SESSION_CODE_LENGTH; i += 1) {
    code += ALPHABET[randomInt(ALPHABET.length)];
  }
  return code;
}

/** blake2b-256 от ASCII-байтов `plwt:1:<код>`, hex с `0x`. */
export function sessionRef(code: string): string {
  const message = new TextEncoder().encode(`plwt:${PLWT_INSTANCE}:${code}`);
  return `0x${bytesToHex(blake2b(message, { dkLen: 32 }))}`;
}

/**
 * кВт·ч так, как их читает кошелёк: до трёх знаков, без хвостовых нулей.
 * Четвёртый знак — не «округлим»: 1 PLWT = 1000 единиц, и дробить единицу
 * сеть не умеет, поэтому такое число в QR не попадёт вовсе.
 */
export function formatKwh(kwh: number): string {
  if (!Number.isFinite(kwh) || kwh <= 0) {
    throw new Error(`kwh must be a positive number, got ${kwh}`);
  }
  const units = kwh * UNITS_PER_KWH;
  if (Math.abs(units - Math.round(units)) > 1e-6) {
    throw new Error(`kwh has more than three decimals: ${kwh}`);
  }
  return String(Math.round(units) / UNITS_PER_KWH);
}

export interface PlwtQrArgs {
  /** `PLWT_STATION_ADDRESS` — адрес станции в сети Trientes. */
  station: string;
  code: string;
  kwh: number;
}

/** `trientes:plwt?instance=1&station=…&session=…&kwh=…` — и ничего сверх. */
export function plwtQr(args: PlwtQrArgs): string {
  const station = args.station.trim();
  if (!station) throw new Error("PLWT_STATION_ADDRESS is not set");
  if (!args.code) throw new Error("session code is required");
  return (
    `trientes:plwt?instance=${PLWT_INSTANCE}` +
    `&station=${station}&session=${args.code}&kwh=${formatKwh(args.kwh)}`
  );
}
