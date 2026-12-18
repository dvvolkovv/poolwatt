// Диспетчер хранилища: что делать с запасом в ближайшие часы.
//
// Этап 4 единого ТЗ называет power bank виртуальной электростанцией, и весь
// смысл в разнице цен: запасать, когда киловатт-час дёшев, отдавать, когда
// дорог. Здесь — только арифметика плана, без базы и без биржи: шаг за шагом
// по ряду цен, с оглядкой на резерв, потолок заряда и мощность объекта.
//
// Что план не делает: он не командует инвертором. Команды на заряд из сети у
// нас нет вовсе, поэтому шаг «запасать» — это рекомендация владельцу и
// основание придержать свою же выработку, а не нажатие кнопки на железе.

import { roundKwh, roundPrice } from "@/lib/exchange/precision";

export type StorageRule = {
  /** Запасать, пока цена ниже этой. Пусто — не запасать. */
  chargeBelowPrice: number | null;
  /** Отдавать, когда цена не ниже этой. Пусто — не отдавать. */
  dischargeAbovePrice: number | null;
  /** Неприкосновенный запас, % ёмкости. */
  minSocPct: number;
  /** Потолок заряда, % ёмкости. */
  maxSocPct: number;
};

export type PlanAction = "charge" | "hold" | "discharge";

export type PlanStep = {
  at: Date;
  price: number;
  action: PlanAction;
  /** Сколько кВт·ч на этом шаге (всегда положительное). */
  kwh: number;
  /** Запас после шага. */
  socKwh: number;
};

export type StoragePlan = {
  steps: PlanStep[];
  chargeKwh: number;
  dischargeKwh: number;
  /** Выручка от отдачи минус стоимость запасённого, в валюте зоны. */
  expectedProfit: number;
  /** Запас в конце плана. */
  endSocKwh: number;
};

export type PlanInput = {
  capacityKwh: number;
  storedKwh: number;
  /** Мощность заряда и разряда объекта, кВт. */
  powerKw: number;
  intervalMinutes: number;
  rule: StorageRule;
  prices: readonly { at: Date; price: number }[];
};

export function buildStoragePlan(input: PlanInput): StoragePlan {
  const capacity = Math.max(0, input.capacityKwh);
  const floor = roundKwh((capacity * clampPct(input.rule.minSocPct)) / 100);
  const ceiling = roundKwh((capacity * clampPct(input.rule.maxSocPct)) / 100);
  const stepKwh = roundKwh((input.powerKw * input.intervalMinutes) / 60);

  let soc = roundKwh(Math.min(Math.max(input.storedKwh, 0), capacity));
  let chargeKwh = 0;
  let dischargeKwh = 0;
  let spent = 0;
  let earned = 0;

  const steps: PlanStep[] = [];

  for (const point of input.prices) {
    const { chargeBelowPrice: low, dischargeAbovePrice: high } = input.rule;

    // Порог отдачи проверяется первым: если ряд цен или правило таковы, что
    // шаг подходит под оба, дорогой час важнее дешёвого.
    if (high != null && point.price >= high && soc > floor && stepKwh > 0) {
      const kwh = roundKwh(Math.min(stepKwh, soc - floor));
      soc = roundKwh(soc - kwh);
      dischargeKwh = roundKwh(dischargeKwh + kwh);
      earned = earned + kwh * point.price;
      steps.push({ at: point.at, price: point.price, action: "discharge", kwh, socKwh: soc });
      continue;
    }

    if (low != null && point.price < low && soc < ceiling && stepKwh > 0) {
      const kwh = roundKwh(Math.min(stepKwh, ceiling - soc));
      soc = roundKwh(soc + kwh);
      chargeKwh = roundKwh(chargeKwh + kwh);
      spent = spent + kwh * point.price;
      steps.push({ at: point.at, price: point.price, action: "charge", kwh, socKwh: soc });
      continue;
    }

    steps.push({ at: point.at, price: point.price, action: "hold", kwh: 0, socKwh: soc });
  }

  return {
    steps,
    chargeKwh,
    dischargeKwh,
    expectedProfit: roundPrice(earned - spent),
    endSocKwh: soc,
  };
}

function clampPct(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(100, Math.max(0, Math.round(value)));
}
