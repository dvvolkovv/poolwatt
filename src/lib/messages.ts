// Английский как основание под каждым языком.
//
// 26 переводов из 29 неполны нарочно — переводчики добирают разделы по мере
// появления. На сервере недостающую **строку** подменял `getMessageFallback`
// в `src/i18n.ts`, и этого хватало ровно до тех пор, пока у языка нет целого
// раздела: клиентский компонент получает свои переводы не от сервера, а от
// `NextIntlClientProvider`, и `useTranslations("nav")` на языке без раздела
// `nav` бросает `MISSING_MESSAGE` прямо в браузере. Гамбургер после этого
// рисует служебные ключи вместо названий разделов.
//
// Поэтому словарь языка кладётся поверх английского, а не вместо него.

export type Messages = Record<string, unknown>;

const isObject = (value: unknown): value is Messages =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Словарь `override` поверх `base`, вглубь. Исходные объекты не меняются:
 * `base` — это общий для всех запросов английский словарь.
 */
export function mergeMessages(base: Messages, override: Messages): Messages {
  const out: Messages = { ...base };
  for (const [key, value] of Object.entries(override)) {
    const current = out[key];
    out[key] =
      isObject(current) && isObject(value)
        ? mergeMessages(current, value)
        : value;
  }
  return out;
}

// ─── Что в строке есть переводить ─────────────────────────────────────────
//
// 2026-12-02: украинский словарь считался полным, потому что все ключи в нём
// были — а 183 значения были английскими строками, когда-то скопированными
// вместо перевода. Проверка «ключ есть» такого не видит. Поэтому полнота
// языка теперь проверяется и по значениям, но сравнивать в лоб нельзя: часть
// строк на любом языке выглядит одинаково — «Poolwatt», «CCS2», «€5–15k»,
// «kWh». Отличает их отсутствие слов сверх имён собственных и единиц.

/** Имена собственные и сокращения, которые не переводятся ни на один язык. */
export const UNTRANSLATABLE = [
  "Poolwatt", "Taler ID", "Telegram", "Twitter", "Tesla", "Schuko", "CHAdeMO",
  "IBAN", "QR", "kWh", "kW", "MWh", "CO2", "CO₂", "SoC", "OCPP", "OCPI",
  "DATEV", "BMD", "SEPA", "API", "PDF", "CSV", "EUR", "USD", "MQTT", "REST",
  "HMAC", "SMS", "PIN", "VAT", "ID", "TOTP", "CCS", "GB/T", "DC", "AC",
  "Apple Pay", "Google Pay", "Visa", "Mastercard", "Wi-Fi", "SLA", "KYB",
  "KYC", "GDPR", "MiCA", "PSD2", "EMI",
] as const;

/**
 * Есть ли в строке слова, которые переводятся. `false` для строк вроде
 * «Poolwatt», «24/7», «+421 900 000 000», «CCS2» — их совпадение с английской
 * строкой ничего не говорит о качестве словаря.
 */
export function worthTranslating(text: string): boolean {
  let rest = text;
  for (const token of UNTRANSLATABLE) rest = rest.split(token).join(" ");
  // Адреса и ссылки-образцы («you@example.com», «https://…») остаются как
  // есть на любом языке: это то, что человек увидит в пустом поле.
  rest = rest.replace(/\S+@\S+\.\S+/g, " ").replace(/https?:\/\/\S+/g, " ");
  return /\p{L}{2}/u.test(rest.replace(/\{[^}]+\}/g, " "));
}
