// Доска плиток под телефон — та же плитка, что в кабинете на мониторе.
//
// Владелец 2026-12-02: «делаем все кнопочки отцентрованными, таким образом,
// чтобы она не юзала по сайту нам ничего ни вправо, ни влево. И никаких, по
// сути, кнопок в виде ссылок. Только плиточки».
//
// Поэтому разделы телефона рисуются не полосой текстовых ссылок, а квадратами
// с содержимым по центру: палец попадает в любую точку, а длинное слово не
// растягивает колонку (`min-w-0` внутри `TILE_CLASS`).
//
// Два столбца, и только два: на экране 412 точек шириной это плитка около
// 190 точек. Три дают 120 — меньше пальца.

import Link from "next/link";
import { accentStyle, DEFAULT_TILE_ACCENT } from "@/lib/cabinet/accents";
import { TILE_CLASS } from "@/components/cabinet/tile";

export function MobileBoard({ children }: { children: React.ReactNode }) {
  return (
    <div
      style={accentStyle(DEFAULT_TILE_ACCENT)}
      data-testid="mobile-board"
      className="mt-4 grid grid-cols-2 gap-3"
    >
      {children}
    </div>
  );
}

export function MobileTile({
  href,
  label,
  glyph,
  value,
  note,
  badge,
  section,
  testId,
}: {
  href: string;
  label: string;
  glyph: string;
  /** Одна цифра под знаком, если за плиткой есть настоящее число. */
  value?: string | null;
  /**
   * Строчка словами под названием: «2 активных», «последний 5 дек». Не цифра
   * и не таблица, поэтому мелким и приглушённым — так её держит макет
   * 2026-12-06.
   */
  note?: string | null;
  /** Счётчик непрочитанного и прочее, что должно быть видно без нажатия. */
  badge?: number | null;
  /** Ключ раздела: по нему e2e находит плитку, как находил ссылку. */
  section?: string;
  testId?: string;
}) {
  return (
    <Link
      href={href}
      prefetch={false}
      aria-label={label}
      data-section={section}
      data-testid={testId}
      data-tile
      className={TILE_CLASS}
    >
      <span
        aria-hidden
        className="text-[26px] leading-none text-[color:var(--tile-line-strong)]"
      >
        {glyph}
      </span>
      <span className="flex min-w-0 flex-col items-center gap-0.5">
        {value && (
          <span className="num text-[22px] font-bold leading-none tracking-[-0.02em] text-foreground">
            {value}
          </span>
        )}
        <span className="text-[13px] font-semibold leading-tight text-muted-strong">
          {label}
        </span>
        {note && (
          <span className="text-[11px] leading-tight text-muted">{note}</span>
        )}
      </span>
      {badge != null && badge > 0 && (
        <span
          className="num absolute right-2 top-2 rounded-full bg-accent px-2 py-0.5 text-[11px] text-accent-foreground"
          data-testid="tile-badge"
        >
          {badge}
        </span>
      )}
    </Link>
  );
}

/**
 * Плитка-действие под карточкой: то же пятно с содержимым по центру, но не
 * квадрат — в ряд из трёх квадраты заняли бы пол-экрана. Нужна и ссылкам, и
 * кнопкам (лист маршрута), чтобы правило «только плитки» держалось и там,
 * где кнопка не ссылка.
 *
 * Собрана отдельно, а не из `TILE_CLASS` с `aspect-auto` сверху: две утилиты
 * одного свойства Tailwind разрешает порядком в таблице стилей, а не
 * порядком в строке, и результат был бы случайным.
 */
export const ACTION_TILE_CLASS =
  "flex min-w-0 items-center justify-center rounded-xl border bg-card px-2 py-3 " +
  "text-center text-[12px] font-semibold uppercase tracking-[0.12em] " +
  "border-[color:var(--tile-line,var(--color-hairline))] " +
  "hover:border-[color:var(--tile-line-strong,var(--color-accent))] transition-colors";
