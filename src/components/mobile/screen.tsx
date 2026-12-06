import Link from "next/link";

/**
 * Every screen below the main one looks the same: a title row with a way
 * back, then one column. The bottom padding clears the tab bar.
 */
export function Screen({
  title,
  back,
  children,
}: {
  title: string;
  back?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-28">
      <header className="flex items-center gap-3 h-12">
        {back && (
          <Link
            href={back}
            aria-label={title}
            className="text-muted text-[20px] leading-none -ml-1 px-1"
          >
            ‹
          </Link>
        )}
        <h1 className="text-[20px] font-semibold tracking-[-0.01em]">{title}</h1>
      </header>
      {children}
    </div>
  );
}

/**
 * Экран вкладки. Отличается от остальных тем, что назад с него некуда — он и
 * есть место, — а сверху стоит шапка с кругом профиля (`AppHeader`), которую
 * страница передаёт готовой: она читает сессию, а это дело страницы.
 *
 * Заголовок необязателен: на главной его нет вовсе, там первым идёт баланс
 * (макет 2026-12-06, экран 1).
 */
export function TabScreen({
  header,
  title,
  subtitle,
  children,
}: {
  header: React.ReactNode;
  title?: string;
  subtitle?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-28">
      {header}
      {title && (
        <h1 className="mt-1 px-0.5 text-[20px] font-semibold tracking-[-0.01em]">
          {title}
        </h1>
      )}
      {subtitle && (
        <p className="mt-0.5 px-0.5 text-[12.5px] text-muted">{subtitle}</p>
      )}
      {children}
    </div>
  );
}

/**
 * Подпись раздела: слово слева в разрядку, уточнение справа. Между досками
 * плиток она единственный разделитель — линеек макет не держит.
 */
export function SectionLabel({
  children,
  aside,
}: {
  children: React.ReactNode;
  aside?: React.ReactNode;
}) {
  return (
    <div className="mt-5 mb-2.5 flex items-center justify-between px-0.5">
      <span className="text-[10px] uppercase tracking-[0.18em] text-muted">
        {children}
      </span>
      {aside && (
        <span className="text-[12px] tracking-[0.04em] text-muted-strong">
          {aside}
        </span>
      )}
    </div>
  );
}
