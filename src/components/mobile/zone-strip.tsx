// «Рынки» — спот по зонам, полосой с прокруткой вбок (макет 2026-12-06,
// экран 1).
//
// Цифры настоящие: цена зоны и время, когда её поставили. Процента «±1,8 %» с
// макета здесь нет и не будет, пока у зоны нет истории спота: придумывать
// движение цены — врать человеку о рынке, на котором он собирается торговать.
// Доля зелёных тоже одна на всю сеть (§16 Green Index), поэтому она стоит
// подписью раздела, а не в клетке зоны.

import Link from "next/link";

export interface ZoneQuote {
  code: string;
  name: string;
  currency: string;
  spot: number | null;
  /** Готовая подпись «обновлено 14:45», или `null`, если цены не ставили. */
  updated: string | null;
}

export function ZoneStrip({
  zones,
  locale,
  activeCode,
}: {
  zones: ZoneQuote[];
  locale: string;
  /** Зона, где у человека больше всего кВт·ч: она подсвечена. */
  activeCode?: string | null;
}) {
  if (zones.length === 0) return null;

  return (
    <div
      className="-mx-4 flex gap-2.5 overflow-x-auto px-4 pb-1"
      data-testid="zone-strip"
    >
      {zones.map((zone) => (
        <Link
          key={zone.code}
          href={`/${locale}/app/exchange?zone=${zone.code}`}
          prefetch={false}
          data-zone={zone.code}
          className={`shrink-0 basis-[128px] rounded-2xl border px-3 py-2.5
                      ${
                        zone.code === activeCode
                          ? "border-accent/50 bg-card-alt"
                          : "border-hairline bg-card"
                      }`}
        >
          <span className="block truncate text-[12px] tracking-[0.06em] text-muted-strong">
            {zone.code} · {zone.name}
          </span>
          <span className="num mt-1.5 block text-[15px]">
            {zone.spot == null ? "—" : zone.spot.toFixed(4)}
            <span className="ml-1 text-[10.5px] text-muted">{zone.currency}</span>
          </span>
          <span className="block truncate text-[10.5px] text-muted">
            {zone.updated ?? "—"}
          </span>
        </Link>
      ))}
    </div>
  );
}
