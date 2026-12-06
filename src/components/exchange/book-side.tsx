// Одна сторона книги заявок §6: уровни цены, объём на уровне и сколько там
// заявок, с полосой глубины на фоне.
//
// Жила разметкой внутри `/exchange/page.tsx`, пока терминал был один. С
// появлением биржи в телефоне (`/app/exchange`) сторона книги стала общей:
// расходиться в том, что считается уровнем, двум терминалам нельзя.

export function BookSide({
  title,
  rows,
  max,
  tone,
  currency,
  emptyLabel,
  testId,
}: {
  title: string;
  rows: { price: number; amountKwh: number; orders: number }[];
  max: number;
  tone: "up" | "down";
  currency: string;
  emptyLabel: string;
  testId?: string;
}) {
  return (
    <div data-testid={testId}>
      <div className="text-[12px] uppercase tracking-[0.14em] text-muted mb-2">{title}</div>
      {rows.length === 0 ? (
        <p className="text-sm text-muted">{emptyLabel}</p>
      ) : (
        <ul className="text-sm">
          {rows.map((r) => (
            <li key={r.price} className="relative border-b border-hairline">
              {/* Полоса глубины: ширина — доля уровня в самом толстом. */}
              <div
                aria-hidden
                className={`absolute inset-y-0 right-0 ${
                  tone === "up" ? "bg-up/10" : "bg-down/10"
                }`}
                style={{ width: `${Math.max(4, (r.amountKwh / max) * 100)}%` }}
              />
              <div className="relative flex justify-between py-1.5 px-1">
                <span className={`num ${tone === "up" ? "text-up" : "text-down"}`}>
                  {r.price.toFixed(4)}
                </span>
                <span className="num">{r.amountKwh.toFixed(3)}</span>
                <span className="num text-muted text-[12px]">{r.orders}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
      <div className="text-[11px] text-muted mt-1.5">{currency}/kWh · kWh · #</div>
    </div>
  );
}
