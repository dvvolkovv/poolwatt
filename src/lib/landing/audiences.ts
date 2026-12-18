// Этап 5 единого ТЗ, блок 4 лендинга: «Разделы для участников — у каждого своя
// выгода и кнопка входа». Семь аудиторий заданы списком, а не разметкой, по той
// же причине, по которой разделы сайта стали `site-nav.ts`: пока ссылки жили в
// вёрстке, никто не проверял, что кнопка «войти» ведёт на существующую
// страницу, и в меню годами стояли адреса с 404.
//
// `href` идёт без языка — его подставляет тот, кто рисует ссылку. Адрес,
// начинающийся с «#», — якорь блока на самом лендинге.

/** Блоки лендинга в порядке ТЗ: на них ссылаются якоря аудиторий и призывы. */
export const LANDING_SECTIONS = [
  "mission",
  "how-it-works",
  "energy-map",
  "participants",
  "mobile-app",
  "trust",
  "act",
] as const;

export type LandingSection = (typeof LANDING_SECTIONS)[number];

/**
 * `awaitingPartner` — выгода настоящая и часть пути уже работает, но вход
 * целиком зависит от внешней стороны (договор с сетевой компанией, подписка на
 * аналитику). Страница говорит об этом словами, а не обещает готовое.
 */
export type AudienceGate = "open" | "awaitingPartner";

export interface Audience {
  /** Ключ строк: `home.audiences.<key>.{title,benefit,cta}`. */
  key: string;
  /** Путь без языка либо якорь блока лендинга. */
  href: string;
  audience: "anyone" | "signedIn";
  gate: AudienceGate;
}

export const LANDING_AUDIENCES: Audience[] = [
  // Производители зелёной энергии — продажа через биржу и сетям.
  { key: "producers", href: "/me/listing", audience: "signedIn", gate: "open" },
  // Домохозяйства — панели и power bank дома, продажа излишков. Финансирование
  // и очередь на установку идут через эскроу, которого нет (этап 3).
  {
    key: "households",
    href: "/me/household",
    audience: "signedIn",
    gate: "open",
  },
  // Владельцы зарядных станций — листинг, клиенты Poolwatt, выпуск PLWT.
  {
    key: "stationOwners",
    href: "/me/charger-operator",
    audience: "signedIn",
    gate: "open",
  },
  // Производители оборудования и монтажники — наряды и оплата по актам.
  {
    key: "installers",
    href: "/me/contractor",
    audience: "signedIn",
    gate: "open",
  },
  // Водители и потребители — зарядка в одном приложении.
  { key: "drivers", href: "/navigator", audience: "anyone", gate: "open" },
  // Сетевые и сбытовые компании — покупка из хранилищ в нужные часы. Стакан по
  // зонам работает, но API для них и статус агрегатора требуют договоров.
  {
    key: "utilities",
    href: "/exchange",
    audience: "anyone",
    gate: "awaitingPartner",
  },
  // Бизнес и инвесторы — аналитика по профициту. Карта на странице есть,
  // подписка — следующая часть этапа 5.
  {
    key: "investors",
    href: "#energy-map",
    audience: "anyone",
    gate: "awaitingPartner",
  },
];

/** Адрес кнопки входа с языком; якорь остаётся якорем. */
export function audienceHref(locale: string, href: string): string {
  if (href.startsWith("#")) return href;
  return href === "/" ? `/${locale}` : `/${locale}${href}`;
}
