import { redirect, notFound } from "next/navigation";
import { setRequestLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { auth } from "@/lib/auth";
import { isPlatformOperator } from "@/lib/admin/access";

export default async function AdminLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);

  const session = await auth();
  if (!session?.user) redirect(`/${locale}/login?callbackUrl=/${locale}/admin`);
  if (!(await isPlatformOperator(session.user.id))) notFound();

  const tNav = await getTranslations("admin");
  const tFeePlans = await getTranslations("feePlans");
  const tLoyalty = await getTranslations("adminLoyalty");
  const tMarkup = await getTranslations("markup");
  const tRoaming = await getTranslations("adminRoaming");
  const tJournal = await getTranslations("adminJournal");
  const tModules = await getTranslations("adminModules");
  const tAnalytics = await getTranslations("adminAnalytics");
  const tEmsp = await getTranslations("adminEmsp");
  const tCardTemplates = await getTranslations("cardTemplates");

  return (
    <main className="bg-bg min-h-[calc(100vh-4rem)]">
      <div className="max-w-[1600px] mx-auto px-4 md:px-12 xl:px-20 py-8 md:py-12">
        <div className="grid grid-cols-1 md:grid-cols-[200px_1fr] gap-8">
          <aside className="md:sticky md:top-20 md:self-start">
            {/* Дверь назад в оболочку §22: панель живёт вне `/app`, и в
                приложении на телефоне нижней панели здесь уже нет — без этой
                ссылки из панели некуда вернуться. Надпись — марка, её не
                переводят. */}
            <Link
              href={`/${locale}/app`}
              prefetch={false}
              className="mb-3 block text-[13px] text-muted md:hidden"
            >
              ← Poolwatt
            </Link>
            {/* Шапка сбоку — дверь в оглавление панели: с любой очереди
                должно быть видно, куда вернуться. Теперь на всех ширинах: с
                телефона боковой список скрыт, и это единственный путь назад
                к разделам. */}
            <Link href={`/${locale}/admin`} prefetch={false} className="mb-6 block">
              <div className="text-[11px] uppercase tracking-[0.18em] text-muted">ADMIN</div>
              <div className="text-[18px] font-semibold">{session.user.username}</div>
            </Link>
            {/* Одиннадцать ссылок в ряд на телефоне превращались в кашу из
                обрезанных слов. Телефону хватает оглавления `/admin`: там те
                же разделы плитками, с числом ожидающих. */}
            <nav className="hidden md:flex md:flex-col">
              <Link
                href={`/${locale}/admin/build-requests`}
                prefetch={false}
                className="text-[14px] text-muted hover:text-foreground py-2 md:py-2.5"
              >
                🔧 {tNav("buildRequest.title")}
              </Link>
              <Link
                href={`/${locale}/admin/listings`}
                prefetch={false}
                className="text-[14px] text-muted hover:text-foreground py-2 md:py-2.5"
              >
                📄 {tNav("navListings")}
              </Link>
              <Link
                href={`/${locale}/admin/contractors`}
                prefetch={false}
                className="text-[14px] text-muted hover:text-foreground py-2 md:py-2.5"
              >
                🏢 {tNav("contractor.title")}
              </Link>
              <Link
                href={`/${locale}/admin/points`}
                prefetch={false}
                className="text-[14px] text-muted hover:text-foreground py-2 md:py-2.5"
              >
                📍 {tNav("navPoints")}
              </Link>
              <Link
                href={`/${locale}/admin/zones`}
                prefetch={false}
                className="text-[14px] text-muted hover:text-foreground py-2 md:py-2.5"
              >
                ⚡ {tNav("navZones")}
              </Link>
              <Link
                href={`/${locale}/admin/roaming`}
                prefetch={false}
                className="text-[14px] text-muted hover:text-foreground py-2 md:py-2.5"
              >
                ✈ {tRoaming("nav")}
              </Link>
              <Link
                href={`/${locale}/admin/marketing`}
                prefetch={false}
                className="text-[14px] text-muted hover:text-foreground py-2 md:py-2.5"
              >
                📣 {tNav("navMarketing")}
              </Link>
              <Link
                href={`/${locale}/admin/fee-plans`}
                prefetch={false}
                className="text-[14px] text-muted hover:text-foreground py-2 md:py-2.5"
              >
                💶 {tFeePlans("nav")}
              </Link>
              {/* Решение владельца 2026-12-19 — наценка Poolwatt для экономистов. */}
              <Link
                href={`/${locale}/admin/markup`}
                prefetch={false}
                className="text-[14px] text-muted hover:text-foreground py-2 md:py-2.5"
              >
                📐 {tMarkup("title")}
              </Link>
              {/* Решение владельца 2026-12-19 — тарифы программы лояльности. */}
              <Link
                href={`/${locale}/admin/loyalty`}
                prefetch={false}
                className="text-[14px] text-muted hover:text-foreground py-2 md:py-2.5"
              >
                🎁 {tLoyalty("title")}
              </Link>
              <Link
                href={`/${locale}/admin/reconciliation`}
                prefetch={false}
                className="text-[14px] text-muted hover:text-foreground py-2 md:py-2.5"
              >
                🧮 {tNav("navReconciliation")}
              </Link>
              {/* §46 — receipts a partner's accountant returned to support. */}
              <Link
                href={`/${locale}/admin/receipt-claims`}
                prefetch={false}
                className="text-[14px] text-muted hover:text-foreground py-2 md:py-2.5"
              >
                🧾 {tNav("navReceiptClaims")}
              </Link>
              {/* Этап 0 единого ТЗ — чем описывается каждый тип источника. */}
              <Link
                href={`/${locale}/admin/card-templates`}
                prefetch={false}
                className="text-[14px] text-muted hover:text-foreground py-2 md:py-2.5"
              >
                🗂 {tCardTemplates("nav")}
              </Link>
              {/* Этап 0 единого ТЗ — какие модули ядра включены и где. */}
              <Link
                href={`/${locale}/admin/modules`}
                prefetch={false}
                className="text-[14px] text-muted hover:text-foreground py-2 md:py-2.5"
              >
                🧩 {tModules("nav")}
              </Link>
              {/* Этап 5 «в» единого ТЗ — заявки на подписку аналитики. */}
              <Link
                href={`/${locale}/admin/analytics`}
                prefetch={false}
                className="text-[14px] text-muted hover:text-foreground py-2 md:py-2.5"
              >
                📈 {tAnalytics("nav")}
              </Link>
              {/* Этап 1 единого ТЗ — мониторинг шлюза eMSP и сверка роуминга. */}
              <Link
                href={`/${locale}/admin/emsp`}
                prefetch={false}
                className="text-[14px] text-muted hover:text-foreground py-2 md:py-2.5"
              >
                🛰 {tEmsp("nav")}
              </Link>
              {/* ред. 7 §4 — входы и действия администраторов. */}
              <Link
                href={`/${locale}/admin/journal`}
                prefetch={false}
                className="text-[14px] text-muted hover:text-foreground py-2 md:py-2.5"
              >
                📜 {tJournal("nav")}
              </Link>
            </nav>
          </aside>
          <section className="min-w-0">{children}</section>
        </div>
      </div>
    </main>
  );
}
