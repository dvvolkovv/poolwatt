// Poolwatt Phase 1 ships with two locales. The reference project (trientes)
// supports 10 — we'll expand here once the wording stabilises (es, de, fr,
// pt-BR, zh-CN, ja, ko, tr planned). Add a locale by:
//   1) appending it here
//   2) creating messages/<locale>.json
//   3) translating LOCALE_LABELS below

export const SUPPORTED_LOCALES = [
  "en", "ru", "de", "sk", "pl", "es", "it", "fr", "uk", "lt", "ja", "zh", "ar",
  "ro", "ka", "uz", "tg", "tk", "tr", "az", "kk", "ce", "he", "fa",
  "vi", "ko", "th", "hi", "ps", "ur",
] as const;

export type Locale = (typeof SUPPORTED_LOCALES)[number];

export const DEFAULT_LOCALE: Locale = "en";

/**
 * Языки, которые показывает выбор языка.
 *
 * Владелец 2026-11-28: «взял язык интерфейса — надеюсь, интерфейс полностью
 * будет на том языке». Пока словарь языка неполон, страница на нём наполовину
 * английская, и предлагать такой язык — обманывать. Поэтому в списке стоят
 * только те языки, у которых переведена каждая строка английского словаря;
 * адреса остальных (`/zh`, `/fa`, …) продолжают работать и добирают
 * английским, их просто никто не предлагает.
 *
 * Список не выдуман: `messages.test.ts` сверяет его с самими словарями и
 * падает, как только язык дособрали, — это и есть напоминание сюда вернуться.
 * Добирает словари `scripts/translate-messages.ts`.
 */
export const COMPLETE_LOCALES: Locale[] = [
  // 2026-12-06: собраны все тридцать. До этого полными были десять, и выбор
  // языка предлагал только их; остальные двадцать работали, добирая
  // английским. Прогон `scripts/translate-messages.ts` под перестройку
  // телефона дособрал каждый словарь до последней строки английского, и
  // `messages.test.ts` это сверяет — список здесь не выдуман.
  //
  // Первыми — пять языков ТЗ §25: украинский, английский, словацкий,
  // литовский, русский.
  "uk", "en", "sk", "lt", "ru",
  "de", "es", "pl", "it", "fr",
  "ja", "zh", "ar", "ro", "ka", "uz", "tg", "tk", "tr", "az",
  "kk", "ce", "he", "fa", "vi", "ko", "th", "hi", "ps", "ur",
];


export const LOCALE_LABELS: Record<Locale, string> = {
  en: "English",
  ru: "Русский",
  de: "Deutsch",
  sk: "Slovenčina",
  pl: "Polski",
  es: "Español",
  it: "Italiano",
  fr: "Français",
  uk: "Українська",
  lt: "Lietuvių",
  ja: "日本語",
  zh: "中文",
  ar: "العربية",
  ro: "Română",
  ka: "ქართული",
  uz: "Oʻzbekcha",
  tg: "Тоҷикӣ",
  tk: "Türkmen",
  tr: "Türkçe",
  az: "Azərbaycanca",
  kk: "Қазақша",
  ce: "Нохчийн",
  he: "עברית",
  fa: "فارسی",
  vi: "Tiếng Việt",
  ko: "한국어",
  th: "ไทย",
  hi: "हिन्दी",
  ps: "پښتو",
  ur: "اردو",
};
