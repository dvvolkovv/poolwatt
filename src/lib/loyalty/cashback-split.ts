/**
 * Раздел кэшбэка между клиентом и программой лояльности — арифметика решения
 * владельца от 2026-12-19.
 *
 * Два источника настройки и одна функция над ними: продавец выставляет
 * ступени своей ставки, программа — долю, которую на этом уровне обслуживания
 * получает клиент. Чистая, потому что одно и то же число печатается клиенту,
 * ложится в бухгалтерию программы и попадает в отчёт продавцу: посчитай их
 * трижды — разойдутся.
 *
 * Три правила, у каждого случай в тесте:
 *
 *   * **ровно порог — это уже новая ступень.** Продавец, обещавший «от ста
 *     киловатт-часов — три процента», обещал их на сотом, а не на сто первом;
 *   * **клиенту округляется вниз, а программе остаётся вычитание.** Второй
 *     процент вместо вычитания однажды даст сумму больше отданной продавцом,
 *     и программа заплатит из своего кармана по ошибке округления;
 *   * **«ставки нет» и «ставка ноль» — разные ответы.** Продавец, не
 *     выставивший ставку, ничего не обещал; продавец, выставивший ноль,
 *     обещал ноль. На экране это разные слова, и отказ здесь — с причиной.
 */

import { roundMoney } from "@/lib/exchange/precision";

export type CashbackLevel = {
  /** Накопленный объём клиента у продавца, с которого действует ставка. */
  minVolumeKwh: number;
  ratePct: number;
};

export type SplitFailure = "OFFER_MISSING" | "TIER_UNKNOWN";

export type CashbackSplit =
  | {
      ok: true;
      /** Сколько отдал продавец. */
      offered: number;
      /** Сколько получает клиент. */
      toClient: number;
      /** Сколько остаётся программе за маркетинговые услуги. */
      toProgram: number;
      currency: string;
      ratePct: number;
      clientSharePct: number;
    }
  | { ok: false; code: SplitFailure };

/** Ступень, действующая на этом объёме; `null` — такой ступени нет. */
export function rateForVolume(
  levels: readonly CashbackLevel[],
  volumeKwh: number,
): CashbackLevel | null {
  let found: CashbackLevel | null = null;
  for (const level of levels) {
    if (level.minVolumeKwh > volumeKwh) continue;
    if (found === null || level.minVolumeKwh > found.minVolumeKwh) found = level;
  }
  return found;
}

/** Копейки вниз: клиенту нельзя отдать больше, чем дал продавец. */
function floorMoney(value: number): number {
  return Math.floor(value * 100 + 1e-9) / 100;
}

export function splitCashback(input: {
  saleAmount: number;
  currency: string;
  levels: readonly CashbackLevel[];
  volumeKwh: number;
  /** Доля уровня обслуживания; `null` — уровня нет, и это отказ. */
  clientSharePct: number | null;
}): CashbackSplit {
  if (input.saleAmount < 0) {
    throw new RangeError(`Сумма продажи не бывает отрицательной: ${input.saleAmount}`);
  }
  if (input.clientSharePct !== null && (input.clientSharePct < 0 || input.clientSharePct > 100)) {
    throw new RangeError(`Доля клиента бывает от 0 до 100 %: ${input.clientSharePct}`);
  }

  const level = rateForVolume(input.levels, input.volumeKwh);
  if (level === null) return { ok: false, code: "OFFER_MISSING" };
  if (input.clientSharePct === null) return { ok: false, code: "TIER_UNKNOWN" };

  const offered = roundMoney((input.saleAmount * level.ratePct) / 100);
  const toClient = floorMoney((offered * input.clientSharePct) / 100);

  return {
    ok: true,
    offered,
    toClient,
    // Вычитанием, а не вторым процентом: две доли, обязанные складываться в
    // отданное, разойдутся на округлении.
    toProgram: roundMoney(offered - toClient),
    currency: input.currency,
    ratePct: level.ratePct,
    clientSharePct: input.clientSharePct,
  };
}
