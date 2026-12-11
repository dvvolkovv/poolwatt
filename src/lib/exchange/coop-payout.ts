// Исполнение выплаты кооператива — ТЗ §21, просьба владельца 2026-12-11
// («чтобы к ней можно было подключать смарт-контракты»).
//
// Расклад и исполнение — разные вещи. Расклад застывает в тот момент, когда
// посчитан (US-10: правка паёв не переписывает объявленную долю). Исполнение
// может пойти позже, частями и с чужим подтверждением — именно так работает
// смарт-контракт: мы отправляем наряд, а «выплачено» узнаём из цепочки.
// Поэтому исполнитель здесь — интерфейс, а не функция, и их две реализации.

import { createHash } from "node:crypto";
import type { Db } from "./audit";
import { assertCoopPayoutContractOpen } from "./gates";
import { creditFiat, debitFiat, getOrCreateWallet } from "./wallet-service";

export type PayoutRail = "INTERNAL" | "CONTRACT";
export type PayoutStatus = "CALCULATED" | "SETTLING" | "PARTIAL" | "SETTLED";

/**
 * Неизменяемая ссылка наряда.
 *
 * Контракт обязан уметь отказать второму наряду с тем же содержанием — это та
 * же идемпотентность, что у нас на `Idempotency-Key`, только на той стороне.
 * 32 байта, потому что `bytes32` контракт хранит дёшево, и потому что из
 * ссылки нельзя узнать ни сумму, ни человека.
 */
export function payoutReference(payoutId: string, memberId: string): string {
  return createHash("sha256").update(`poolwatt:coop-payout:${payoutId}:${memberId}`).digest("hex");
}

/**
 * Состояние выплаты выводится из строк, а не живёт своей жизнью: два
 * источника правды о том, выплачены ли деньги, — худшее, что здесь можно
 * сделать. Поле в базе есть, но пишется всегда из этой функции.
 *
 * Нулевая доля (член без паёв) не держит выплату в «частично»: платить ноль
 * нечем и незачем.
 */
export function payoutStatusFrom(
  allocations: { amount: number; paidAt: Date | null }[],
): PayoutStatus {
  const payable = allocations.filter((a) => a.amount > 0);
  if (payable.length === 0) return "SETTLED";
  const paid = payable.filter((a) => a.paidAt !== null).length;
  if (paid === 0) return "CALCULATED";
  return paid === payable.length ? "SETTLED" : "PARTIAL";
}

export interface PayoutInstruction {
  allocationId: string;
  memberId: string;
  /** Кому: получатель внутри Poolwatt. */
  userId: string;
  amount: number;
  currency: string;
  reference: string;
}

export interface PayoutContext {
  payoutId: string;
  coopId: string;
  zoneId: string;
  /** Касса: кошелёк компании кооператива в зоне кооператива. */
  treasuryWalletId: string;
  actorUserId: string;
}

export interface PayoutSettlement {
  allocationId: string;
  /** true — деньги у члена. Для контракта это ставит не наш код. */
  settled: boolean;
  settlementRef: string | null;
  failureReason: string | null;
}

export interface PayoutExecutor {
  rail: PayoutRail;
  settle(
    db: Db,
    ctx: PayoutContext,
    items: PayoutInstruction[],
  ): Promise<PayoutSettlement[]>;
}

/**
 * Кошелёк Poolwatt — то, что мы умеем сегодня и без чьего-либо разрешения.
 *
 * Списание с кассы одно на всю выплату, а не по строке: касса уже под
 * блокировкой, и одно движение на наряд читается в журнале как одна выплата.
 * Кошелька у члена может не быть — он создаётся, как при первой зарядке.
 */
export const internalWalletExecutor: PayoutExecutor = {
  rail: "INTERNAL",
  async settle(db, ctx, items) {
    const total = items.reduce((sum, i) => sum + i.amount, 0);
    if (!(total > 0)) return [];

    await debitFiat(db, ctx.treasuryWalletId, total, `coop.payout:${ctx.payoutId}`, ctx.actorUserId);

    const settlements: PayoutSettlement[] = [];
    for (const item of items) {
      const wallet = await getOrCreateWallet(item.userId, ctx.zoneId, db);
      await creditFiat(
        db,
        wallet.id,
        item.amount,
        `coop.payout:${ctx.payoutId}`,
        ctx.actorUserId,
      );
      settlements.push({
        allocationId: item.allocationId,
        settled: true,
        // Внутреннее движение узнаётся по кошельку получателя: журнал кошелька
        // держит обе половины под `coop.payout:<id>`.
        settlementRef: `wallet:${wallet.id}`,
        failureReason: null,
      });
    }
    return settlements;
  },
};

/**
 * Смарт-контракт. Закрыт гейтом: цепочки, адреса контракта и ответа на
 * «кто держит ключи и платит газ» нет, а выдумывать их нельзя.
 *
 * Открытый, он отправляет наряд и **не** ставит «выплачено»: это сделает
 * подтверждение из цепочки по ссылке наряда. Поэтому строки возвращаются
 * неоплаченными, а выплата встаёт в `SETTLING` — состояние, которого не было
 * бы, если склеить расклад с исполнением.
 */
export const contractExecutor: PayoutExecutor = {
  rail: "CONTRACT",
  async settle(_db, _ctx, items) {
    assertCoopPayoutContractOpen();
    return items.map((item) => ({
      allocationId: item.allocationId,
      settled: false,
      settlementRef: null,
      failureReason: null,
    }));
  },
};

export function executorFor(rail: PayoutRail): PayoutExecutor {
  return rail === "CONTRACT" ? contractExecutor : internalWalletExecutor;
}
