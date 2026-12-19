// `PricingProductData` и `EVSEPricing` → тарифы ядра.
//
// Продукт OICP устроен проще элемента OCPI: одна цена за одну размерность,
// окна действия и несколько дополнительных плат. Поэтому перевод прямой, с
// тремя оговорками:
//
//   * движок считает время в часах, а OICP умеет минуты — цена за минуту
//     умножается на 60;
//   * минимальную и максимальную плату движок выразить не умеет, и продукт с
//     ними **отклоняется целиком**: потерять минимальную плату значит
//     недосчитать водителю, потерять максимальную — пересчитать;
//   * ставки НДС в OICP нет ни одной, поэтому во всех строках `vat: null` —
//     своей ставки мы не подставляем никогда.

import type { CatalogueParty, CatalogueTariffInput } from "../catalogue";
import type { DayOfWeek, PriceComponent, TariffElement, TariffRestrictions } from "../tariff";
import type {
  OicpAvailabilityTime,
  OicpEvsePricing,
  OicpPricingProductData,
  OicpPricingProductDataRecord,
} from "./types";

const OPERATOR_RE = /^([A-Za-z]{2})[*-]?([A-Za-z0-9]{3})$/;
/** EvseID: `SK*ABC*E100`, `SK-ABC-E100`, `SKABCE100`. */
const EVSE_RE = /^([A-Za-z]{2})[*-]?([A-Za-z0-9]{3})[*-]?E?([A-Za-z0-9*-]{1,30})$/;
const CURRENCY_RE = /^[A-Z]{3}$/;
const TIME_RE = /^([01]\d|2[0-4]):([0-5]\d)$/;

const WORKDAYS: readonly DayOfWeek[] = [
  "MONDAY",
  "TUESDAY",
  "WEDNESDAY",
  "THURSDAY",
  "FRIDAY",
];
const WEEKEND: readonly DayOfWeek[] = ["SATURDAY", "SUNDAY"];
const DAYS: Readonly<Record<string, DayOfWeek>> = {
  monday: "MONDAY",
  tuesday: "TUESDAY",
  wednesday: "WEDNESDAY",
  thursday: "THURSDAY",
  friday: "FRIDAY",
  saturday: "SATURDAY",
  sunday: "SUNDAY",
};

class ProductUnusableError extends Error {}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function price(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new ProductUnusableError(`${what}: цены нет`);
  }
  if (value < 0) throw new ProductUnusableError(`${what}: цена отрицательная (${value})`);
  return value;
}

/** Цена за единицу размерности → размерность и цена движка (время — за час). */
function byUnit(unit: string, amount: number, what: string): { type: PriceComponent["type"]; price: number } {
  const key = unit.trim().toUpperCase();
  if (key === "KILOWATT_HOUR" || key === "KWH") return { type: "ENERGY", price: amount };
  if (key === "HOUR") return { type: "TIME", price: amount };
  // Движок считает время в часах; цена за минуту — это цена за час / 60.
  if (key === "MINUTE") return { type: "TIME", price: round2(amount * 60) };
  throw new ProductUnusableError(`${what}: незнакомая размерность ${unit || "<пусто>"}`);
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function daysOf(on: string): readonly DayOfWeek[] | undefined {
  const key = on.trim().toLowerCase();
  if (!key || key === "everyday") return undefined;
  if (key === "workdays") return WORKDAYS;
  if (key === "weekend") return WEEKEND;
  const day = DAYS[key];
  if (day) return [day];
  throw new ProductUnusableError(`незнакомое окно действия: ${on}`);
}

/** «00:00–24:00» — это не окно, а отсутствие окна. */
function windowOf(begin: string, end: string): { startTime?: string; endTime?: string } {
  if (!begin && !end) return {};
  if (!TIME_RE.test(begin) || !TIME_RE.test(end)) {
    throw new ProductUnusableError(`окно действия не в виде ЧЧ:ММ: ${begin}–${end}`);
  }
  const wholeDay = (begin === "00:00" && (end === "24:00" || end === "00:00"));
  return wholeDay ? {} : { startTime: begin, endTime: end };
}

/**
 * Ограничения элемента — только окно действия продукта.
 *
 * `MaximumProductChargingPower` ограничением **не становится**, хотя соблазн
 * есть. В OICP продукт сеанса называет сам CPO полем `PartnerProductID` в CDR,
 * а мощности в CDR нет ни в одном поле. Элемент с ограничением по мощности
 * движок на таком сеансе не выберет («наверное, быстрый разъём» на счёте
 * водителя не бывает) — и неоплачиваемым стал бы каждый роуминговый сеанс.
 */
function restrictionsOf(
  availability: OicpAvailabilityTime | undefined,
): TariffRestrictions | undefined {
  const restrictions: TariffRestrictions = {};
  if (availability) {
    const days = daysOf(text(availability.on));
    if (days) restrictions.dayOfWeek = days;
    const period = (availability.Periods ?? [])[0];
    Object.assign(restrictions, windowOf(text(period?.begin), text(period?.end)));
  }
  return Object.keys(restrictions).length > 0 ? restrictions : undefined;
}

function componentsOf(record: OicpPricingProductDataRecord, defaults: {
  unit: string;
}): PriceComponent[] {
  const unit = text(record.ReferenceUnit) || defaults.unit;
  const base = byUnit(unit, price(record.PricePerReferenceUnit, "основная цена"), "основная цена");
  const components: PriceComponent[] = [{ ...base, vat: null }];

  for (const reference of record.AdditionalReferences ?? []) {
    const kind = text(reference.AdditionalReference).toUpperCase();
    const amount = price(reference.PricePerAdditionalReferenceUnit, `плата ${kind}`);
    if (kind === "PARKING FEE") {
      const parking = byUnit(
        text(reference.AdditionalReferenceUnit) || "MINUTE",
        amount,
        "плата за простой",
      );
      components.push({ type: "PARKING_TIME", price: parking.price, vat: null });
      continue;
    }
    if (kind === "FEE") {
      components.push({ type: "FLAT", price: amount, vat: null });
      continue;
    }
    // MINIMUM FEE и MAXIMUM FEE движок выразить не умеет.
    throw new ProductUnusableError(
      `плата «${kind}» в тарифе не выражается: продукт не принят целиком`,
    );
  }

  return components;
}

export type TariffsResult = {
  party: CatalogueParty;
  tariffs: CatalogueTariffInput[];
  rejected: { tariffId: string; reason: string }[];
};

export function toTariffs(
  data: OicpPricingProductData,
  options: { hubId: string },
): TariffsResult {
  const operator = text(data.OperatorID);
  const match = OPERATOR_RE.exec(operator);
  if (!match) {
    throw new Error(`Цены без разбираемого OperatorID: ${operator || "<пусто>"}`);
  }
  const countryCode = match[1].toUpperCase();
  const partyId = match[2].toUpperCase();
  const prefix = `${countryCode}*${partyId}`;

  const party: CatalogueParty = {
    hubId: options.hubId,
    countryCode,
    partyId,
    role: "CPO",
    name: text(data.OperatorName) || prefix,
    status: "UNKNOWN",
  };

  const tariffs: CatalogueTariffInput[] = [];
  const rejected: { tariffId: string; reason: string }[] = [];
  const defaultCurrency = text(data.PricingDefaultPriceCurrency).toUpperCase();
  const defaultUnit = text(data.PricingDefaultReferenceUnit);

  for (const record of data.PricingProductDataRecords ?? []) {
    const productId = text(record.ProductID);
    const tariffId = productId ? `${prefix}:${productId}` : `${prefix}:<без ProductID>`;
    try {
      if (!productId) throw new ProductUnusableError("нет ProductID");

      const currency = (text(record.ProductPriceCurrency) || defaultCurrency).toUpperCase();
      if (!CURRENCY_RE.test(currency)) {
        throw new ProductUnusableError(`валюта не по ISO 4217: ${currency || "<пусто>"}`);
      }

      const components = componentsOf(record, { unit: defaultUnit });
      const windows = record.IsValid24hours ? [] : record.ProductAvailabilityTimes ?? [];
      const elements: TariffElement[] =
        windows.length === 0
          ? [{ priceComponents: components }]
          : windows.map((availability) => ({
              priceComponents: components,
              ...withRestrictions(restrictionsOf(availability)),
            }));

      tariffs.push({
        hubId: options.hubId,
        tariffId,
        currency,
        elements,
      });
    } catch (error) {
      if (error instanceof ProductUnusableError) {
        rejected.push({ tariffId, reason: error.message });
        continue;
      }
      throw error;
    }
  }

  return { party, tariffs, rejected };
}

function withRestrictions(
  restrictions: TariffRestrictions | undefined,
): { restrictions?: TariffRestrictions } {
  return restrictions ? { restrictions } : {};
}

/**
 * `EVSEPricing` → список тарифов точки. В OICP продукты привязаны к точке, а не
 * к разъёму, поэтому все разъёмы точки получают один и тот же список.
 *
 * Оператор берётся из самого `EvseID`: `ProviderID` в этом сообщении — это мы,
 * а не CPO, и приставить его к тарифу значило бы назвать чужую цену своей.
 */
export function evseTariffIds(
  records: readonly OicpEvsePricing[],
): { evseId: string; tariffIds: string[] }[] {
  const out: { evseId: string; tariffIds: string[] }[] = [];
  for (const record of records) {
    const evseId = text(record.EvseID);
    const match = EVSE_RE.exec(evseId);
    if (!match) continue;
    const prefix = `${match[1].toUpperCase()}*${match[2].toUpperCase()}`;
    out.push({
      evseId,
      tariffIds: (record.EvseIDProductList ?? [])
        .map((product) => text(product))
        .filter(Boolean)
        .map((product) => `${prefix}:${product}`),
    });
  }
  return out;
}
