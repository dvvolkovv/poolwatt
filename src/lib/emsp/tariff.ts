// Тарифный движок CPO — этап 1 единого ТЗ («Роуминг через Hubject»), пункт 7
// перечня сдачи: «алгоритм расчёта цены из тарифа CPO».
//
// Форма тарифа взята из OCPI 2.2.1 (раздел Tariffs), потому что она
// опубликована и ею же будет говорить второй хаб. Адаптер OICP 2.3 приводит
// `PricingProductData` Hubject к этой же форме — так ядро шлюза не зависит от
// протокола, как и требует ТЗ.
//
// Деньги здесь ничего не двигают: это чистый счёт. Поэтому гейт
// `hubRoamingOpen` движка не касается — закрытый гейт означает, что чужих
// станций и их тарифов в системе нет вовсе, а не что арифметику нельзя
// проверить.

import { roundMoney } from "@/lib/exchange/precision";

export type PriceComponentType = "ENERGY" | "TIME" | "PARKING_TIME" | "FLAT";

export type DayOfWeek =
  | "MONDAY"
  | "TUESDAY"
  | "WEDNESDAY"
  | "THURSDAY"
  | "FRIDAY"
  | "SATURDAY"
  | "SUNDAY";

export type PriceComponent = {
  type: PriceComponentType;
  /** Цена за единицу размерности в валюте тарифа, как её передал CPO. */
  price: number;
  /**
   * Ставка НДС, как её передал CPO. Поля нет — `null`: своей ставки мы не
   * подставляем никогда (то же правило, что в `receipts/vat.ts`).
   */
  vat?: number | null;
  /** Шаг тарификации: Вт·ч для ENERGY, секунды для TIME и PARKING_TIME. */
  stepSize?: number;
};

export type TariffRestrictions = {
  /** "HH:MM" в часовом поясе станции. Начало больше конца — окно через полночь. */
  startTime?: string;
  endTime?: string;
  /** "YYYY-MM-DD" по местной дате станции. */
  startDate?: string;
  endDate?: string;
  /** Считается от объёма всего сеанса, а не периода: так в OCPI. */
  minKwh?: number;
  maxKwh?: number;
  minPowerKw?: number;
  maxPowerKw?: number;
  minDurationSec?: number;
  maxDurationSec?: number;
  dayOfWeek?: readonly DayOfWeek[];
};

export type TariffElement = {
  priceComponents: readonly PriceComponent[];
  restrictions?: TariffRestrictions;
};

export type CpoTariff = {
  id: string;
  /** ISO 4217, как передал CPO. */
  currency: string;
  elements: readonly TariffElement[];
  /** Часовой пояс станции: ограничения по времени — местные. */
  timeZone: string;
};

/**
 * Период зарядки, как его отдаёт CDR (`charging_periods[]`). Разбиение на
 * периоды делает сам CPO, и в нём уже учтено, где кончился дневной тариф и
 * начался ночной. Раскладывать сеанс по часам своими руками — значит гадать,
 * сколько кВт·ч пришлось на каждый час; гадание на счёте водителя недопустимо.
 */
export type ChargingPeriod = {
  startedAt: Date;
  energyKwh: number;
  /** Время под зарядкой в этом периоде. */
  durationSec: number;
  /** Простой после окончания зарядки. */
  parkingSec?: number;
  /** Максимальная мощность периода — для ограничений по мощности. */
  powerKw?: number;
};

export type PriceLine = {
  type: PriceComponentType;
  /** Единиц размерности после шага: кВт·ч, часы, сеансы. */
  quantity: number;
  unitPrice: number;
  amount: number;
  vat: number | null;
  /** Какой элемент тарифа дал эту строку — для разбора спора. */
  tariffElementIndex: number;
};

export type PriceBreakdown = {
  currency: string;
  lines: readonly PriceLine[];
  /** Сумма строк — цена CPO без наценки Poolwatt. */
  cpoTotal: number;
  /** НДС, как его передал CPO. `null` — ставки нет ни у одной строки. */
  vatAmount: number | null;
};

/** Нет тарифа — старт запрещён (ТЗ). В API приложения — `TARIFF_UNKNOWN`. */
export class TariffUnknownError extends Error {}

const CURRENCY_RE = /^[A-Z]{3}$/;
const DAYS: readonly DayOfWeek[] = [
  "SUNDAY",
  "MONDAY",
  "TUESDAY",
  "WEDNESDAY",
  "THURSDAY",
  "FRIDAY",
  "SATURDAY",
];

type LocalMoment = { date: string; minutes: number; day: DayOfWeek };

/** Местные дата, время и день недели станции для момента периода. */
function localMoment(at: Date, timeZone: string): LocalMoment {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(at);
  } catch {
    // Часовой пояс станции пришёл кривой — считать по нему нельзя, а брать
    // свой значит молча посчитать ночной тариф по чужим часам.
    throw new TariffUnknownError(
      `Станция передала неизвестный часовой пояс: ${timeZone}`,
    );
  }
  const get = (type: Intl.DateTimeFormatPart["type"]) =>
    parts.find((part) => part.type === type)?.value ?? "";
  const date = `${get("year")}-${get("month")}-${get("day")}`;
  const minutes = Number(get("hour")) * 60 + Number(get("minute"));
  // День недели — из той же местной даты, в полдень, чтобы сдвиг пояса не
  // перекинул его на соседний.
  const day = DAYS[new Date(`${date}T12:00:00Z`).getUTCDay()];
  return { date, minutes, day };
}

function minutesOfDay(hhmm: string): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(hhmm.trim());
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

type SessionTotals = {
  energyKwh: number;
  durationSec: number;
};

function matches(
  restrictions: TariffRestrictions | undefined,
  period: ChargingPeriod,
  session: SessionTotals,
  timeZone: string,
): boolean {
  if (!restrictions) return true;
  const moment = localMoment(period.startedAt, timeZone);

  if (restrictions.startDate && moment.date < restrictions.startDate) return false;
  if (restrictions.endDate && moment.date > restrictions.endDate) return false;

  if (restrictions.startTime || restrictions.endTime) {
    const from = restrictions.startTime ? minutesOfDay(restrictions.startTime) : 0;
    const to = restrictions.endTime ? minutesOfDay(restrictions.endTime) : 24 * 60;
    if (from === null || to === null) return false;
    const inside =
      from <= to
        ? moment.minutes >= from && moment.minutes < to
        : // Окно через полночь: 22:00–06:00.
          moment.minutes >= from || moment.minutes < to;
    if (!inside) return false;
  }

  if (restrictions.dayOfWeek && !restrictions.dayOfWeek.includes(moment.day)) {
    return false;
  }

  if (period.powerKw !== undefined) {
    if (restrictions.minPowerKw !== undefined && period.powerKw < restrictions.minPowerKw) {
      return false;
    }
    if (restrictions.maxPowerKw !== undefined && period.powerKw > restrictions.maxPowerKw) {
      return false;
    }
  } else if (
    restrictions.minPowerKw !== undefined ||
    restrictions.maxPowerKw !== undefined
  ) {
    // Мощность неизвестна — элемент, который о ней говорит, не подходит:
    // «наверное, быстрый разъём» на счёте водителя не бывает.
    return false;
  }

  if (restrictions.minKwh !== undefined && session.energyKwh < restrictions.minKwh) {
    return false;
  }
  if (restrictions.maxKwh !== undefined && session.energyKwh > restrictions.maxKwh) {
    return false;
  }
  if (
    restrictions.minDurationSec !== undefined &&
    session.durationSec < restrictions.minDurationSec
  ) {
    return false;
  }
  if (
    restrictions.maxDurationSec !== undefined &&
    session.durationSec > restrictions.maxDurationSec
  ) {
    return false;
  }

  return true;
}

/**
 * Наше чтение OCPI 2.2.1: элементы тарифа упорядочены, и на каждую
 * размерность берётся первый по порядку элемент, у которого есть компонент
 * этой размерности и чьи ограничения подходят периоду. Правило записано в
 * одном месте нарочно: при сертификации хаба его придётся сверить с
 * эталонными примерами Hubject, и сверять надо будет здесь.
 */
function pick(
  tariff: CpoTariff,
  type: PriceComponentType,
  period: ChargingPeriod,
  session: SessionTotals,
): { component: PriceComponent; index: number } | null {
  for (let index = 0; index < tariff.elements.length; index += 1) {
    const element = tariff.elements[index];
    const component = element.priceComponents.find((item) => item.type === type);
    if (!component) continue;
    if (!matches(element.restrictions, period, session, tariff.timeZone)) continue;
    return { component, index };
  }
  return null;
}

/** Ключ строки разбивки: размерность плюс элемент, который её дал. */
type BucketKey = `${PriceComponentType}:${number}`;

type Bucket = {
  type: PriceComponentType;
  index: number;
  component: PriceComponent;
  /** Сырые единицы до шага: кВт·ч для ENERGY, секунды для времени. */
  raw: number;
};

/** Шаг применяется к сумме размерности за сеанс, а не к каждому периоду. */
function applyStep(type: PriceComponentType, raw: number, stepSize?: number): number {
  if (!stepSize || stepSize <= 0) return raw;
  if (type === "ENERGY") {
    // stepSize в Вт·ч.
    const stepKwh = stepSize / 1000;
    return Math.ceil(raw / stepKwh - 1e-9) * stepKwh;
  }
  // TIME и PARKING_TIME: stepSize в секундах.
  return Math.ceil(raw / stepSize - 1e-9) * stepSize;
}

export function priceTariff(
  tariff: CpoTariff,
  periods: readonly ChargingPeriod[],
): PriceBreakdown {
  if (!CURRENCY_RE.test(tariff.currency)) {
    throw new TariffUnknownError(
      `Валюта тарифа не по ISO 4217: ${tariff.currency}`,
    );
  }
  if (tariff.elements.length === 0) {
    throw new TariffUnknownError("Тариф CPO пуст: цены в нём нет");
  }
  if (periods.length === 0) {
    throw new TariffUnknownError("Сеанс без периодов зарядки: считать нечего");
  }

  const session: SessionTotals = {
    energyKwh: periods.reduce((sum, period) => sum + period.energyKwh, 0),
    durationSec: periods.reduce((sum, period) => sum + period.durationSec, 0),
  };

  const buckets = new Map<BucketKey, Bucket>();
  const add = (
    chosen: { component: PriceComponent; index: number },
    type: PriceComponentType,
    raw: number,
  ): void => {
    const key: BucketKey = `${type}:${chosen.index}`;
    const bucket = buckets.get(key);
    if (bucket) bucket.raw += raw;
    else
      buckets.set(key, {
        type,
        index: chosen.index,
        component: chosen.component,
        raw,
      });
  };
  const addIfAny = (
    type: PriceComponentType,
    period: ChargingPeriod,
    raw: number,
  ): void => {
    if (raw <= 0) return;
    const chosen = pick(tariff, type, period, session);
    if (chosen) add(chosen, type, raw);
  };

  // Цена энергии ищется у каждого периода, даже у того, где кВт·ч ноль: ответ
  // на вопрос «есть ли в тарифе цена за энергию» не зависит от того, сколько
  // её взяли в этом периоде.
  let anyPriced = false;
  for (const period of periods) {
    const energy = pick(tariff, "ENERGY", period, session);
    if (energy) {
      anyPriced = true;
      if (period.energyKwh > 0) add(energy, "ENERGY", period.energyKwh);
    }
    if (pick(tariff, "TIME", period, session)) anyPriced = true;
    addIfAny("TIME", period, period.durationSec);
    addIfAny("PARKING_TIME", period, period.parkingSec ?? 0);
  }

  // Плата за сеанс — один раз на сеанс, а не на период: это плата за сеанс.
  const flat = pick(tariff, "FLAT", periods[0], session);
  if (flat) {
    anyPriced = true;
    buckets.set(`FLAT:${flat.index}`, {
      type: "FLAT",
      index: flat.index,
      component: flat.component,
      raw: 1,
    });
  }

  // Ни одна цена тарифа к сеансу не подошла — считать нечем, и ноль здесь был
  // бы бесплатной зарядкой за чужой счёт. Отдельного требования «цена за
  // энергию обязательна» нет: в OICP почасовой продукт (`ReferenceUnit: HOUR`)
  // — обычный тариф станции переменного тока, и отказывать ему значило бы
  // снять с карты настоящие станции.
  if (!anyPriced) {
    throw new TariffUnknownError(
      "Ни одна цена тарифа CPO к сеансу не подошла: такой тариф не тариф",
    );
  }

  const ORDER: readonly PriceComponentType[] = [
    "FLAT",
    "ENERGY",
    "TIME",
    "PARKING_TIME",
  ];
  const lines: PriceLine[] = [...buckets.values()]
    .sort(
      (a, b) =>
        ORDER.indexOf(a.type) - ORDER.indexOf(b.type) || a.index - b.index,
    )
    .map((bucket) => {
      const stepped = applyStep(bucket.type, bucket.raw, bucket.component.stepSize);
      // Время считается в часах — цена в тарифе за час.
      const quantity =
        bucket.type === "TIME" || bucket.type === "PARKING_TIME"
          ? stepped / 3600
          : stepped;
      return {
        type: bucket.type,
        quantity,
        unitPrice: bucket.component.price,
        amount: roundMoney(quantity * bucket.component.price),
        vat: bucket.component.vat ?? null,
        tariffElementIndex: bucket.index,
      };
    });

  // Итог — сложением округлённых строк: тогда напечатанная разбивка сходится
  // с суммой до цента, а это и есть «до 0,01» из критерия приёмки.
  const cpoTotal = roundMoney(lines.reduce((sum, line) => sum + line.amount, 0));

  const taxed = lines.filter((line) => line.vat !== null);
  const vatAmount =
    taxed.length === 0
      ? null
      : roundMoney(
          taxed.reduce((sum, line) => sum + line.amount * ((line.vat ?? 0) / 100), 0),
        );

  return { currency: tariff.currency, lines, cpoTotal, vatAmount };
}
