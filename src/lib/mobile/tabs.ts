// §20 decides what a phone shows. The bottom bar holds five slots at most —
// more than that and the targets stop being thumb-sized — so everything that
// is not a tab lives behind the "more" hub (§22 screens 4, 5, 6, 7, 8, 10).
//
// The line that matters for the bar is "signed in or not", not the §20 tier.
// §20 calls an account without KYC a guest, but there is no KYC provider yet
// (§26) and the platform already lets any signed-in account hold a kWh wallet
// and buy (US-07). Hiding the wallet behind a verification nobody can pass
// would leave the app with three working screens. The tier still decides the
// badge and which sections the hub lists.

export type MobileTab = "home" | "wallet" | "charge" | "more" | "profile";

export type MobileSection =
  | "work"
  | "chat"
  | "station"
  | "coop"
  | "bookings"
  | "support"
  | "account"
  | "card"
  | "contacts"
  | "roaming"
  // §32.1 — станции по пути на введённом запасе хода.
  | "routePlan"
  // §6, §9 — терминал биржи: книга заявок зоны и своя заявка.
  | "exchange"
  // §9 — панель оператора. Единственный раздел, который живёт вне оболочки:
  // его страницы — это админка сайта, а не экраны §22.
  | "admin";

export interface ShellCapabilities {
  signedIn: boolean;
  hasAsset: boolean;
  isCoopMember: boolean;
  /** §47 — сотрудник сети с правом видеть наряды. Его экран — US-49. */
  isStaff: boolean;
  /** §9 — оператор платформы (роль ADMIN). Хаб ведёт его в панель. */
  isOperator: boolean;
}

/** A visitor gets §20's "карта зарядных станций, цены, регистрация". */
export function visibleTabs(signedIn: boolean): MobileTab[] {
  if (!signedIn) return ["home", "charge", "profile"];
  return ["home", "wallet", "charge", "more", "profile"];
}

export const TAB_HREF: Record<MobileTab, string> = {
  home: "",
  wallet: "/wallet",
  charge: "/charge",
  more: "/more",
  profile: "/profile",
};

/**
 * The hub. Order matters: the section a person opens most often comes first,
 * and for a prosumer that is their own station (§22.6). An account that both
 * produces and holds shares keeps both entries — `readUserStatus` collapses
 * the two into one badge, which is why the flags travel separately.
 */
export function moreSections(caps: ShellCapabilities): MobileSection[] {
  if (!caps.signedIn) return [];
  const sections: MobileSection[] = [];
  // Панель оператора — впереди даже нарядов: в телефон с ней и заходят, а
  // другой двери в админку из оболочки §22 нет (шапку сайта с гамбургером
  // здесь глотает ChromeGate).
  if (caps.isOperator) sections.push("admin");
  // Наряды впереди всего: для инженера это работа, а не настройка. Чат
  // команды §48 — сразу за ними, по той же причине.
  if (caps.isStaff) sections.push("work", "chat");
  if (caps.hasAsset) sections.push("station");
  if (caps.isCoopMember) sections.push("coop");
  // Биржа — первой из общих разделов: это деньги и кВт·ч, и просьюмер
  // приходит сюда продавать то, что показала его станция.
  // Брони идут до счёта и карты: ими пользуются сегодня, а счёт и карта
  // ждут EMI.
  // Поддержка идёт сразу за бронями: §51 обещает, что заявку видно, и
  // искать её не должно быть дольше, чем отправить.
  // «По маршруту» стоит рядом с бронями: водитель приходит сюда перед
  // дорогой, а бронирует найденное тут же (§32).
  sections.push("exchange", "routePlan", "bookings", "support", "account", "card", "contacts", "roaming");
  return sections;
}

export const SECTION_HREF: Record<MobileSection, string> = {
  work: "/work-orders",
  chat: "/chat",
  station: "/station",
  coop: "/coop",
  bookings: "/bookings",
  support: "/tickets",
  account: "/account",
  card: "/card",
  contacts: "/contacts",
  roaming: "/roaming",
  routePlan: "/route",
  exchange: "/exchange",
  admin: "/admin",
};

/**
 * Разделы, чьи страницы лежат вне оболочки: адрес считается от локали, а не
 * от `/app`. Панель оператора — один такой: переносить §9 в телефонные
 * экраны незачем, её страницы и так доска плиток.
 */
const OUTSIDE_SHELL: ReadonlySet<MobileSection> = new Set(["admin"]);

/** Адрес плитки раздела — с оболочкой или мимо неё. */
export function sectionHref(locale: string, section: MobileSection): string {
  const path = SECTION_HREF[section];
  return OUTSIDE_SHELL.has(section)
    ? `/${locale}${path}`
    : `/${locale}/app${path}`;
}

/**
 * Знак на плитке раздела. Не переводится: это рисунок, а не слово.
 * Владелец 2026-12-02 попросил убрать из телефона кнопки-ссылки — хаб стал
 * доской плиток, а плитке нужен знак.
 */
export const SECTION_GLYPH: Record<MobileSection, string> = {
  work: "\u{1F6E0}",
  chat: "\u{1F4AC}",
  station: "\u{1F50C}",
  coop: "\u{1F91D}",
  bookings: "\u{1F4C5}",
  support: "\u2049",
  account: "\u{1F3E6}",
  card: "\u{1F4B3}",
  contacts: "\u21C4",
  roaming: "\u2708",
  routePlan: "\u{1F9ED}",
  exchange: "\u21C5",
  admin: "\u{1F6E1}",
};
