// Переключатель «Список / Карта» — ТЗ §27 («Карта и список пунктов»).
//
// Владелец 2026-12-02: «если у нас появляется список по умолчанию, то чтобы
// была возможность, по сути, переключиться на карту».
//
// Две плитки, а не две ссылки: правило владельца на этот прогон — «никаких
// кнопок в виде ссылок, только плиточки», и содержимое по центру. Вид живёт в
// адресе (`/app/charge` — список, `/app/map` — карта), поэтому найденный вид
// можно сохранить и отправить, а кнопка «назад» браузера работает.

import Link from "next/link";

export function ViewSwitch({
  listHref,
  mapHref,
  current,
  labels,
}: {
  listHref: string;
  mapHref: string;
  current: "list" | "map";
  labels: { list: string; map: string };
}) {
  const cell =
    "flex min-w-0 items-center justify-center rounded-xl px-3 py-2.5 text-center " +
    "text-[13px] font-semibold uppercase tracking-[0.14em] transition-colors";
  const on = "bg-accent text-accent-foreground";
  const off = "text-muted";

  return (
    <nav
      data-testid="view-switch"
      className="mt-3 grid grid-cols-2 gap-1 rounded-2xl border border-hairline bg-card p-1"
    >
      <Link
        href={listHref}
        prefetch={false}
        data-view="list"
        aria-current={current === "list" ? "page" : undefined}
        className={`${cell} ${current === "list" ? on : off}`}
      >
        {labels.list}
      </Link>
      <Link
        href={mapHref}
        prefetch={false}
        data-view="map"
        aria-current={current === "map" ? "page" : undefined}
        className={`${cell} ${current === "map" ? on : off}`}
      >
        {labels.map}
      </Link>
    </nav>
  );
}
