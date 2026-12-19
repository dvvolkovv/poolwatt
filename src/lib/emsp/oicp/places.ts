// Страна и часовой пояс точки, как их приходится добывать из OICP.
//
// Две честности этого файла:
//
//   * страну OICP передаёт в alpha-3 (`SVK`), а ядро хранит alpha-2 (`SK`) —
//     перевод таблицей, а не обрезкой кода до двух знаков: `AUT` обрезалось бы
//     в `AU`, то есть Австрия стала бы Австралией;
//   * часового пояса OICP не передаёт вовсе, а ограничения тарифа — местные.
//     Пояс выводится из страны и только там, где у страны он один. Страна с
//     несколькими поясами без явного указания — отказ, потому что ошибка в
//     поясе означает ночную цену, выставленную днём.

/** Страна или пояс, которые мы не берёмся называть. */
export class PlaceUnknownError extends Error {}

/** ЕЭЗ, Швейцария, Великобритания и соседи стран запуска. */
const ALPHA3: Readonly<Record<string, string>> = {
  AUT: "AT",
  BEL: "BE",
  BGR: "BG",
  BIH: "BA",
  CHE: "CH",
  CYP: "CY",
  CZE: "CZ",
  DEU: "DE",
  DNK: "DK",
  ESP: "ES",
  EST: "EE",
  FIN: "FI",
  FRA: "FR",
  GBR: "GB",
  GRC: "GR",
  HRV: "HR",
  HUN: "HU",
  IRL: "IE",
  ISL: "IS",
  ITA: "IT",
  LIE: "LI",
  LTU: "LT",
  LUX: "LU",
  LVA: "LV",
  MDA: "MD",
  MLT: "MT",
  MNE: "ME",
  NLD: "NL",
  NOR: "NO",
  POL: "PL",
  PRT: "PT",
  ROU: "RO",
  SRB: "RS",
  SVK: "SK",
  SVN: "SI",
  SWE: "SE",
  TUR: "TR",
  UKR: "UA",
};

const ALPHA2 = new Set(Object.values(ALPHA3));

/**
 * Код страны ядра (alpha-2) из того, что передал хаб. OCPI-хабы присылают
 * двухзначный код — он проходит как есть, но только если это код из таблицы.
 */
export function alpha2Of(country: string): string {
  const code = (country ?? "").trim().toUpperCase();
  if (code.length === 3) {
    const mapped = ALPHA3[code];
    if (!mapped) throw new PlaceUnknownError(`Неизвестный код страны: ${code}`);
    return mapped;
  }
  if (code.length === 2 && ALPHA2.has(code)) return code;
  throw new PlaceUnknownError(`Неизвестный код страны: ${country}`);
}

/**
 * Часовой пояс страны — только для стран с одним поясом. Многопоясные страны
 * здесь отсутствуют намеренно: пояс такой точки должен прийти от CPO, а до тех
 * пор точка в каталог не ложится. Испании и Португалии в таблице нет по той же
 * причине: Канары, Мадейра и Азоры живут не по времени материка, отдельного
 * кода страны у них нет, и «обычно это материк» — не основание считать деньги.
 */
const ZONES: Readonly<Record<string, string>> = {
  AT: "Europe/Vienna",
  BA: "Europe/Sarajevo",
  BE: "Europe/Brussels",
  BG: "Europe/Sofia",
  CH: "Europe/Zurich",
  CY: "Asia/Nicosia",
  CZ: "Europe/Prague",
  DE: "Europe/Berlin",
  DK: "Europe/Copenhagen",
  EE: "Europe/Tallinn",
  FI: "Europe/Helsinki",
  FR: "Europe/Paris",
  GB: "Europe/London",
  GR: "Europe/Athens",
  HR: "Europe/Zagreb",
  HU: "Europe/Budapest",
  IE: "Europe/Dublin",
  IS: "Atlantic/Reykjavik",
  IT: "Europe/Rome",
  LI: "Europe/Vaduz",
  LT: "Europe/Vilnius",
  LU: "Europe/Luxembourg",
  LV: "Europe/Riga",
  MD: "Europe/Chisinau",
  ME: "Europe/Podgorica",
  MT: "Europe/Malta",
  NL: "Europe/Amsterdam",
  NO: "Europe/Oslo",
  PL: "Europe/Warsaw",
  RO: "Europe/Bucharest",
  RS: "Europe/Belgrade",
  SE: "Europe/Stockholm",
  SI: "Europe/Ljubljana",
  SK: "Europe/Bratislava",
  TR: "Europe/Istanbul",
  UA: "Europe/Kyiv",
};

export function timeZoneOf(countryAlpha2: string): string {
  const code = (countryAlpha2 ?? "").trim().toUpperCase();
  const zone = ZONES[code];
  if (!zone) {
    throw new PlaceUnknownError(
      `Часовой пояс страны ${code || "?"} по коду не определяется: нужен пояс от CPO`,
    );
  }
  return zone;
}
