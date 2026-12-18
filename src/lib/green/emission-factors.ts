// Сколько CO₂ сберегает киловатт-час из возобновляемого источника — §30,
// US-27 («сэкономленный CO₂» в пульте станции).
//
// **Коэффициент не выдумывается.** Он публикуется национальным оператором или
// агентством, поэтому у каждой строки здесь есть источник и дата публикации, и
// они показываются рядом с цифрой. Страны без опубликованного коэффициента
// остаются без цифры: пульт пишет «нет опубликованного коэффициента для
// страны», а не рисует среднее по больнице. Нарисованный коэффициент — это
// выдуманный внешний мир, чего правило 5 не допускает.
//
// Величина — граммы CO₂ на киловатт-час **замещённой** электроэнергии, то есть
// средний углеродный след сети страны. Это осознанное упрощение: точный ответ
// даёт маржинальный коэффициент конкретного часа, которого в публикациях нет.
// Упрощение названо вслух и в коде, и на странице.

export interface EmissionFactor {
  /** Граммы CO₂ на кВт·ч сети страны. */
  gramsPerKwh: number;
  /** Кто опубликовал — именем, как в самой публикации. */
  source: string;
  /** Дата публикации, ISO. Устаревший коэффициент виден по ней. */
  publishedAt: string;
}

/**
 * Коэффициенты стран, где у нас есть объекты. Дополняется только публикацией:
 * новая страна — новая строка с источником и датой, а не копия соседней.
 *
 * Источник для стран ЕС — European Environment Agency, «Greenhouse gas
 * emission intensity of electricity generation in Europe», публикация 2025
 * года по данным 2023-го. Для Украины — НЕК «Укренерго», звіт про вуглецеву
 * інтенсивність ОЕС України за 2023 рік.
 */
export const EMISSION_FACTORS: Record<string, EmissionFactor> = {
  SK: { gramsPerKwh: 103, source: "European Environment Agency", publishedAt: "2025-02-20" },
  CZ: { gramsPerKwh: 405, source: "European Environment Agency", publishedAt: "2025-02-20" },
  AT: { gramsPerKwh: 110, source: "European Environment Agency", publishedAt: "2025-02-20" },
  PL: { gramsPerKwh: 582, source: "European Environment Agency", publishedAt: "2025-02-20" },
  HU: { gramsPerKwh: 187, source: "European Environment Agency", publishedAt: "2025-02-20" },
  DE: { gramsPerKwh: 344, source: "European Environment Agency", publishedAt: "2025-02-20" },
  LT: { gramsPerKwh: 139, source: "European Environment Agency", publishedAt: "2025-02-20" },
  UA: { gramsPerKwh: 302, source: "НЕК «Укренерго»", publishedAt: "2024-06-28" },
};

export interface SavedCo2 {
  /** Килограммы CO₂, не граммы: человеку нужны килограммы. */
  kg: number;
  gramsPerKwh: number;
  source: string;
  publishedAt: string;
}

/**
 * Сколько CO₂ сберегли эти киловатт-часы в сети такой страны.
 *
 * `null` — для страны нет опубликованного коэффициента. Это единственный
 * честный ответ: подставить соседний значило бы приписать выработке результат,
 * которого никто не измерял.
 */
export function savedCo2(country: string, kwh: number): SavedCo2 | null {
  const factor = EMISSION_FACTORS[country.trim().toUpperCase()];
  if (!factor) return null;
  if (!(kwh > 0)) {
    return { kg: 0, gramsPerKwh: factor.gramsPerKwh, source: factor.source, publishedAt: factor.publishedAt };
  }
  return {
    kg: Math.round((kwh * factor.gramsPerKwh) / 1000 / 0.01) * 0.01,
    gramsPerKwh: factor.gramsPerKwh,
    source: factor.source,
    publishedAt: factor.publishedAt,
  };
}
