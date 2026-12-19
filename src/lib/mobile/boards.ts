// Что телефон показывает плитками. Один каталог мест, две доски из него:
// «найти» на вкладке зарядки и профиль за кругом в шапке.
//
// Макет, который владелец принял 2026-12-06
// (`docs/superpowers/specs/assets/2026-12-06-mobile-three-tabs-mockup.html`),
// отменил хаб «Моё»: внизу остались три вкладки, а всё остальное разошлось по
// двум доскам. Правила макета, которые держит этот файл:
//
//   * закрытая возможность не исчезает и не притворяется кнопкой — плитка
//     остаётся пунктирной и подписывает, чего ждёт («ждёт провайдера», «ждёт
//     заключения»). Поэтому у закрытой плитки нет адреса: её
//     рисует `ClosedTile`, а не ссылка;
//   * плитка, которой у человека нет оснований видеть, отсутствует, а не
//     гаснет: станция есть только у того, у кого есть объект, наряды — только
//     у сотрудника сети.
//
// Гейты читаются из окружения теми же функциями, что и серверные действия
// (`src/lib/exchange/gates.ts`): доска не решает сама, открыта ли возможность.

import { hubRoamingOpen, transfersOpen } from "@/lib/exchange/gates";
import type { ShellCapabilities } from "./tabs";

export type MobileDest =
  // §9 — панель оператора.
  | "admin"
  // §47, §48 — работа сотрудника сети.
  | "work"
  | "chat"
  // §27, §32, §34 — где зарядиться.
  | "map"
  | "routePlan"
  | "bookings"
  | "favorites"
  | "roaming"
  | "complaint"
  // §22.11 — учётная запись.
  | "profileLogin"
  | "security"
  | "language"
  | "tokens"
  // §26 — документы и проверки.
  | "identity"
  | "company"
  // §19, §21, §24 — деньги. Банковского счёта и карты здесь нет и не будет:
  // решение владельца 2026-12-19 — только криптоэквайринг.
  | "crypto"
  | "transfers"
  | "receipts"
  // §30, §31, §47 — своё предприятие.
  | "producer"
  | "network"
  | "contractor"
  | "construction"
  | "coop"
  | "station"
  // §51 — поддержка и выход.
  | "support"
  | "signOut";

export interface MobileTileSpec {
  key: MobileDest;
  /** Ждёт внешнюю сторону: плитка немая и подписана. */
  gated: boolean;
}

export const PROFILE_GROUP_KEYS = [
  "panel",
  "account",
  "documents",
  "money",
  "business",
  "work",
  "support",
] as const;

export type ProfileGroupKey = (typeof PROFILE_GROUP_KEYS)[number];

export interface ProfileGroup {
  key: ProfileGroupKey;
  tiles: MobileTileSpec[];
}

type Env = Record<string, string | undefined>;

/**
 * Возможности, у которых провайдера нет вовсе — ни кода, ни переключателя.
 * Переключатель в `gates.ts` появляется там, где за ним есть что включать;
 * здесь включать пока нечего, и плитка честно говорит, чего ждёт.
 */
const ALWAYS_CLOSED: ReadonlySet<MobileDest> = new Set([
  // §26 — проверка личности: провайдера KYC нет.
  "identity",
  // Свой кошелёк клиента: сеть Trientes названа, кошелёк ещё не построен
  // (разбор PLWT от 2026-12-04, ответы владельца 2026-12-15).
  "crypto",
]);

function isGated(key: MobileDest, env: Env): boolean {
  if (ALWAYS_CLOSED.has(key)) return true;
  // §24.4 — перевод кВт·ч ждёт юридического заключения.
  if (key === "transfers") return !transfersOpen(env);
  // Этап 1 единого ТЗ — зарядка на чужих станциях: ждёт ID провайдера
  // мобильности и договора eMSP с хабом. Экраны построены и живут по прямому
  // адресу; плитка молчит, пока чужих станций нет ни одной.
  if (key === "roaming") return !hubRoamingOpen(env);
  return false;
}

const tile = (key: MobileDest, env: Env): MobileTileSpec => ({
  key,
  gated: isGated(key, env),
});

/**
 * Доска профиля — то, что открывается кругом в шапке. Группы идут в порядке
 * макета: сначала то, чем человек правит собой, потом документы, деньги,
 * предприятие, работа и выход.
 *
 * Панель оператора стоит впереди всего: другой двери в §9 из оболочки §22
 * нет — шапку сайта с гамбургером здесь глотает `ChromeGate`.
 */
export function profileGroups(
  caps: ShellCapabilities,
  env: Env = process.env,
): ProfileGroup[] {
  if (!caps.signedIn) return [];
  const groups: ProfileGroup[] = [];
  const t = (key: MobileDest) => tile(key, env);

  if (caps.isOperator) groups.push({ key: "panel", tiles: [t("admin")] });

  groups.push({
    key: "account",
    tiles: [t("profileLogin"), t("security"), t("language"), t("tokens")],
  });

  groups.push({ key: "documents", tiles: [t("identity"), t("company")] });

  groups.push({
    key: "money",
    tiles: [t("crypto"), t("transfers"), t("receipts")],
  });

  // «Моё предприятие»: пульт продаж — только у того, у кого есть объект;
  // остальным на его месте стоит дверь в листинг (§30.1).
  const business: MobileTileSpec[] = [];
  if (caps.hasAsset) business.push(t("station"));
  else business.push(t("producer"));
  business.push(t("network"), t("contractor"), t("construction"));
  if (caps.isCoopMember) business.push(t("coop"));
  groups.push({ key: "business", tiles: business });

  // Наряды и чат команды — работа, а не настройка, поэтому отдельной группой
  // и впереди поддержки.
  if (caps.isStaff) groups.push({ key: "work", tiles: [t("work"), t("chat")] });

  groups.push({ key: "support", tiles: [t("support"), t("signOut")] });

  return groups;
}

/**
 * «Найти» на вкладке зарядки. Гостю §20 обещает «карта зарядных станций,
 * цены» — карта и маршрут работают без входа; бронь, избранное, роуминг и
 * жалоба требуют счёта, и обещать их гостю незачем.
 */
export function chargeTiles(
  caps: ShellCapabilities,
  env: Env = process.env,
): MobileTileSpec[] {
  const t = (key: MobileDest) => tile(key, env);
  if (!caps.signedIn) return [t("map"), t("routePlan")];
  return [
    t("map"),
    t("routePlan"),
    t("bookings"),
    t("favorites"),
    t("roaming"),
    t("complaint"),
  ];
}

/** Экраны оболочки: адрес считается от `/app`. */
const SHELL_HREF: Partial<Record<MobileDest, string>> = {
  work: "/work-orders",
  chat: "/chat",
  map: "/map",
  routePlan: "/route",
  bookings: "/bookings",
  roaming: "/roaming",
  complaint: "/complaint",
  transfers: "/contacts",
  // Чеки — это история зарядок: у каждой строки своя ссылка на чек.
  receipts: "?kind=charge",
  coop: "/coop",
  station: "/station",
  support: "/tickets",
};

/**
 * Страницы вне оболочки. Переносить их в телефонные экраны незачем: настройки
 * и кабинеты предприятий — это те же доски плиток, и на телефоне они уже
 * читаются (§9 панель так и живёт с 2026-12-06).
 */
const SITE_HREF: Partial<Record<MobileDest, string>> = {
  admin: "/admin",
  profileLogin: "/me/settings",
  security: "/me/settings/two-factor",
  language: "/me/settings/interface",
  tokens: "/me/settings/api-tokens",
  company: "/me/listing",
  producer: "/me/listing",
  network: "/me/charger-operator",
  contractor: "/me/contractor",
  construction: "/me/build-requests",
  favorites: "/me/favorites",
};

/** Адрес плитки, или `null` у того, что ещё не существует. */
export function destHref(locale: string, key: MobileDest): string | null {
  const site = SITE_HREF[key];
  if (site) return `/${locale}${site}`;
  const shell = SHELL_HREF[key];
  return shell === undefined ? null : `/${locale}/app${shell}`;
}

/** Знак на плитке. Не переводится: это рисунок, а не слово. */
export const DEST_GLYPH: Record<MobileDest, string> = {
  admin: "\u{1F6E1}",
  work: "⊠",
  chat: "✉",
  map: "◍",
  routePlan: "∿",
  bookings: "⊞",
  favorites: "★",
  roaming: "⇄",
  complaint: "⚠",
  profileLogin: "◉",
  security: "⬢",
  language: "⊙",
  tokens: "⌬",
  identity: "▣",
  company: "▦",
  crypto: "⬡",
  transfers: "⇄",
  receipts: "▤",
  producer: "✦",
  network: "⌁",
  contractor: "⚙",
  construction: "⊞",
  coop: "◎",
  station: "∿",
  support: "☎",
  signOut: "⇥",
};
