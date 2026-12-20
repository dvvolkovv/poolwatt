// Оглавление панели оператора. ТЗ §9 «Панель оператора».
//
// До этого модуля у `/admin` не было своей страницы: боковое меню админки
// рисовал `admin/layout.tsx`, а сам адрес отдавал 404, и попасть в панель
// можно было только зная адрес конкретной очереди. Владелец 2026-12-06:
// «я не понимаю, где у нас админка».
//
// Правила, которые этот файл держит:
//   * раздел ведёт на страницу, которая есть на диске, и боковое меню с
//     оглавлением знают одни и те же разделы (это сверяет `overview.test.ts`,
//     тем же приёмом, что `site-nav.test.ts` и `cabinet/tiles.test.ts`);
//   * число на карточке — ровно то, что человек увидит, открыв её: поэтому у
//     раздела с очередью есть `filter`, и ссылка несёт тот же отбор, по
//     которому посчитано число.

import { prisma } from "@/lib/prisma";

/** Очередь, число которой печатает карточка раздела. */
export type QueueKey =
  | "listings"
  | "buildRequests"
  | "contractors"
  | "points"
  | "receiptClaims"
  | "content"
  | "analyticsSubs";

export interface AdminSection {
  /** Ключ строк интерфейса: `adminOverview.section.<key>`. */
  key: string;
  /** Адрес без языка. */
  href: string;
  icon: string;
  /** Очередь, которую считает карточка. Без неё карточка — просто дверь. */
  queue?: QueueKey;
  /** Отбор в адресе, по которому посчитано число очереди. */
  filter?: string;
}

/**
 * Порядок — «где стоит работа», а не алфавит: сначала очереди, которые ждут
 * решения человека, потом разделы, куда заходят по своей воле.
 */
export const ADMIN_SECTIONS: AdminSection[] = [
  { key: "listings", href: "/admin/listings", icon: "📄", queue: "listings" },
  {
    key: "buildRequests",
    href: "/admin/build-requests",
    icon: "🔧",
    queue: "buildRequests",
    filter: "status=OPEN",
  },
  {
    key: "contractors",
    href: "/admin/contractors",
    icon: "🏢",
    queue: "contractors",
    filter: "status=PENDING",
  },
  { key: "points", href: "/admin/points", icon: "📍", queue: "points" },
  {
    key: "receiptClaims",
    href: "/admin/receipt-claims",
    icon: "🧾",
    queue: "receiptClaims",
  },
  { key: "zones", href: "/admin/zones", icon: "⚡" },
  { key: "roaming", href: "/admin/roaming", icon: "✈" },
  { key: "feePlans", href: "/admin/fee-plans", icon: "💶" },
  // Решение владельца 2026-12-19 — уровни обслуживания клиента и тарифы
  // программы лояльности поверх кэшбэка, который задают продавцы.
  { key: "loyalty", href: "/admin/loyalty", icon: "🎁" },
  // Решение владельца 2026-12-19 — базовая наценка 18 % и поправки к ней;
  // правят её экономисты, а не программист.
  { key: "markup", href: "/admin/markup", icon: "📐" },
  { key: "reconciliation", href: "/admin/reconciliation", icon: "🧮" },
  // §41 — материалы партнёров тоже ждут решения человека, и до 2026-12-09
  // их число на карточке не печаталось: раздел был просто дверью.
  { key: "marketing", href: "/admin/marketing", icon: "📣", queue: "content" },
  // Этап 0 единого ТЗ — поля карточек по типам источника.
  { key: "cardTemplates", href: "/admin/card-templates", icon: "🗂" },
  // Этап 0 единого ТЗ — какие модули ядра включены, где и у каких ролей.
  { key: "modules", href: "/admin/modules", icon: "🧩" },
  // Этап 5 «в» единого ТЗ — заявки на подписку аналитики ждут решения
  // человека, пока нет эквайринга: доступ выдаёт оператор.
  {
    key: "analyticsSubs",
    href: "/admin/analytics",
    icon: "📈",
    queue: "analyticsSubs",
  },
  // Этап 1 единого ТЗ — мониторинг шлюза eMSP и сверка роуминга. Очереди у
  // шлюза нет: число на карточке обязано совпадать с тем, что человек увидит,
  // открыв её, а «требует внимания» — это не очередь, а состояние.
  { key: "emsp", href: "/admin/emsp", icon: "🛰" },
  // ред. 7 §4 — кто входил и что делали администраторы. Дверь, не очередь.
  { key: "journal", href: "/admin/journal", icon: "📜" },
];

export type AdminQueueCounts = Record<QueueKey, number>;

/** Адрес раздела с языком и с тем же отбором, по которому посчитано число. */
export function sectionHref(locale: string, section: AdminSection): string {
  return `/${locale}${section.href}${section.filter ? `?${section.filter}` : ""}`;
}

/**
 * Сколько в каждой очереди ждёт решения. Отборы повторяют те, на которых
 * открываются сами страницы: `listings` и `points` открываются на «ждёт
 * решения» сами, остальным ссылка несёт отбор.
 */
export async function readAdminQueues(): Promise<AdminQueueCounts> {
  const [
    listings,
    buildRequests,
    contractors,
    points,
    receiptClaims,
    content,
    analyticsSubs,
  ] = await Promise.all([
    prisma.listingApplication.count({ where: { status: "SUBMITTED" } }),
    prisma.buildRequest.count({ where: { status: "OPEN" } }),
    prisma.contractor.count({ where: { status: "PENDING" } }),
    prisma.acceptancePoint.count({ where: { status: "REVIEW" } }),
    prisma.receiptClaim.count({ where: { status: "OPEN" } }),
    prisma.marketingContent.count({ where: { status: "REVIEW" } }),
    prisma.analyticsSubscription.count({ where: { status: "REQUESTED" } }),
  ]);
  return {
    listings,
    buildRequests,
    contractors,
    points,
    receiptClaims,
    content,
    analyticsSubs,
  };
}
