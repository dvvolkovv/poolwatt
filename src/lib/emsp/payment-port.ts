// Интерфейс шлюза к эквайрингу Trientes — этап 1 единого ТЗ, раздел
// «Платёжный контур».
//
// **Здесь только тип, и это нарочно.** Реализации нет и выдумать её нельзя:
// эквайринга Trientes у нас нет ни адреса, ни ключей, ни курса, ни договора —
// гейт `cryptoAcquiringOpen` закрыт, и открывает его владелец. Тип нужен
// сейчас, потому что машина состояний (`session-state.ts`) называет
// требуемое действие с деньгами, и имена действий должны совпадать с тем, что
// в ТЗ записано за эквайрингом.
//
// Когда реализация появится, она ляжет за гейтом: закрыто означает, что
// шлюз не берёт холдов и не списывает, а не что он делает вид.

import { cryptoAcquiringOpen } from "@/lib/exchange/gates";

export type MoneyAmount = {
  /** Сумма в валюте тарифа CPO. */
  amount: number;
  /** ISO 4217. */
  currency: string;
};

export type HoldResult = {
  holdId: string;
  /** Сколько это в крипте по курсу на момент холда — считает эквайринг. */
  cryptoAmount: string;
  cryptoCurrency: string;
  rate: string;
};

export type ChargeExtraResult =
  | { ok: true; captured: MoneyAmount }
  | { ok: false; reason: "INSUFFICIENT_FUNDS"; shortfall: MoneyAmount };

/**
 * Пять методов из ТЗ, один в один. `capture` принимает `cdrId`, потому что
 * финальное списание допустимо только по CDR, и номер CDR — основание
 * списания, а не пометка.
 */
export interface PaymentPort {
  /** Перед StartSession. */
  hold(userId: string, amount: MoneyAmount): Promise<HoldResult>;
  /** Старт не состоялся. */
  release(holdId: string): Promise<void>;
  /** Пришёл CDR: списать итог, остаток холда вернуть. */
  capture(holdId: string, amount: MoneyAmount, cdrId: string): Promise<void>;
  /** CDR больше холда. */
  chargeExtra(
    userId: string,
    amount: MoneyAmount,
    cdrId: string,
  ): Promise<ChargeExtraResult>;
  /** Корректировка или спор. */
  refund(cdrId: string, amount: MoneyAmount): Promise<void>;
}

/**
 * Кто сейчас исполняет эти пять методов. Никто — и различать это от закрытого
 * гейта важно: гейт закрыт решением владельца, а реализации нет решением
 * обстоятельств. Открой владелец гейт сегодня — удержание всё равно некому
 * сделать, и шлюз обязан сказать именно это, а не «включено, но не работает».
 */
export type AcquiringAttempt =
  | { ok: true; port: PaymentPort }
  | { ok: false; code: "ACQUIRING_CLOSED" | "ACQUIRING_NOT_BUILT" };

export function acquiring(
  env: Record<string, string | undefined> = process.env,
): AcquiringAttempt {
  if (!cryptoAcquiringOpen(env)) return { ok: false, code: "ACQUIRING_CLOSED" };
  // Реализации нет. Когда команда Trientes принесёт адрес и ключи, она
  // появится здесь — и только здесь.
  return { ok: false, code: "ACQUIRING_NOT_BUILT" };
}
