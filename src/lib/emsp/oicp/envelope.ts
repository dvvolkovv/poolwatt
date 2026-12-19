// Разбор конверта ответа хаба.
//
// Оператор в OICP лежит не в самой записи точки, а в обёртке
// `OperatorEvseData`. Не проставить его записям — значит получить выгрузку без
// стороны: каждая точка уйдёт в пропущенные «нет OperatorID», и карта останется
// пустой при совершенно исправном обмене.
//
// Форму конверта Hubject описывает по-разному в REST и в SOAP, поэтому здесь
// принимаются несколько видов обёртки, но **не принимается пустота**: ответ, в
// котором нужного ключа нет вовсе, — это отказ разбора, а не «станций нет».
// Разница на деньгах: пустую полную выгрузку каталог трактовал бы как «у CPO
// кончились станции».

import type {
  OicpEvseDataRecord,
  OicpEvsePricing,
  OicpEvseStatusRecord,
  OicpPricingProductData,
} from "./types";

type Bag = Record<string, unknown>;

class EnvelopeError extends Error {}

function bag(value: unknown): Bag | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Bag) : null;
}

function array(value: unknown): unknown[] | null {
  return Array.isArray(value) ? value : null;
}

/** `content` или `result` в REST-обёртке Hubject, если он есть. */
function unwrap(body: unknown): Bag {
  const root = bag(body);
  if (!root) throw new EnvelopeError("Ответ хаба не объект");
  return bag(root.content) ?? bag(root.result) ?? root;
}

export function evseDataRecordsOf(body: unknown): OicpEvseDataRecord[] {
  const root = unwrap(body);
  const data = bag(root.EvseData) ?? root;

  const operators = array(data.OperatorEvseData);
  if (operators) {
    const records: OicpEvseDataRecord[] = [];
    for (const entry of operators) {
      const operator = bag(entry);
      if (!operator) continue;
      const list = array(operator.EvseDataRecord) ?? [];
      for (const record of list) {
        const item = bag(record);
        if (!item) continue;
        records.push({
          // Оператора самой записи не затираем: она главнее обёртки.
          OperatorID: operator.OperatorID as string | undefined,
          OperatorName: operator.OperatorName as string | undefined,
          ...(item as OicpEvseDataRecord),
        });
      }
    }
    return records;
  }

  const flat = array(data.EvseDataRecord);
  if (flat) return flat.filter((item) => bag(item)) as OicpEvseDataRecord[];

  throw new EnvelopeError("В ответе нет ни OperatorEvseData, ни EvseDataRecord");
}

export function evseStatusRecordsOf(body: unknown): OicpEvseStatusRecord[] {
  const root = unwrap(body);
  const data = bag(root.EvseStatuses) ?? root;

  const operators = array(data.OperatorEvseStatus);
  if (operators) {
    const records: OicpEvseStatusRecord[] = [];
    for (const entry of operators) {
      const operator = bag(entry);
      if (!operator) continue;
      for (const record of array(operator.EvseStatusRecord) ?? []) {
        const item = bag(record);
        if (item) records.push(item as OicpEvseStatusRecord);
      }
    }
    return records;
  }

  const flat = array(data.EvseStatusRecord);
  if (flat) return flat.filter((item) => bag(item)) as OicpEvseStatusRecord[];

  throw new EnvelopeError("В ответе нет ни OperatorEvseStatus, ни EvseStatusRecord");
}

export function pricingProductDataOf(body: unknown): OicpPricingProductData[] {
  const root = unwrap(body);
  const list = array(root.PricingProductData);
  if (!list) throw new EnvelopeError("В ответе нет PricingProductData");
  return list.filter((item) => bag(item)) as OicpPricingProductData[];
}

export function evsePricingOf(body: unknown): OicpEvsePricing[] {
  const root = unwrap(body);
  const list = array(root.EvsePricing);
  if (!list) throw new EnvelopeError("В ответе нет EvsePricing");
  return list.filter((item) => bag(item)) as OicpEvsePricing[];
}
