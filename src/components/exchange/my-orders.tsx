// «Мои заявки» — список US-06: что выставлено, сколько в резерве и кнопка
// отзыва, пока интервал поставки не начался.
//
// Общий для терминала на мониторе и для биржи в телефоне: правило «отозвать
// можно только до начала поставки» должно выглядеть одинаково в обоих, иначе
// человек, нажавший «Отменить» в телефоне, не поймёт, почему на мониторе
// кнопки нет.

import { formatInterval } from "@/lib/exchange/terminal-view";
import { CancelOrderButton } from "./cancel-order-button";

/** Заявка, уже переведённая из Decimal в числа вызывающей страницей. */
export interface MyOrderRow {
  id: string;
  side: "BUY" | "SELL";
  status: string;
  amountKwh: number;
  limitPrice: number | null;
  filledKwh: number;
  reservedFiat: number;
  rejectReason: string | null;
  intervalStart: Date | null;
}

export interface MyOrdersLabels {
  title: string;
  empty: string;
  cancel: string;
  filled: string;
  spot: string;
  reserved: string;
  delivering: string;
}

const OPEN_STATUSES = ["NEW", "PARTIALLY_FILLED"];

export function MyOrders({
  rows,
  currency,
  intervalMinutes,
  now,
  labels,
}: {
  rows: MyOrderRow[];
  currency: string;
  intervalMinutes: number;
  now: Date;
  labels: MyOrdersLabels;
}) {
  return (
    <div data-testid="my-orders">
      <h2 className="text-[13px] uppercase tracking-[0.14em] text-muted mb-3">
        {labels.title}
      </h2>
      {rows.length === 0 ? (
        <p className="text-sm text-muted">{labels.empty}</p>
      ) : (
        <ul className="text-sm divide-y divide-hairline">
          {rows.map((o) => {
            const open = OPEN_STATUSES.includes(o.status);
            // US-06 — отозвать можно только до начала интервала.
            const delivering =
              o.intervalStart != null && o.intervalStart.getTime() <= now.getTime();
            return (
              <li key={o.id} className="py-2.5 flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className={o.side === "BUY" ? "text-up" : "text-down"}>
                      {o.side}
                    </span>
                    <span className="num">{o.amountKwh.toFixed(3)} kWh</span>
                    {o.limitPrice != null && (
                      <span className="num text-muted">@ {o.limitPrice.toFixed(4)}</span>
                    )}
                  </div>
                  <div className="text-[12px] text-muted">
                    {o.status}
                    {o.filledKwh > 0 && (
                      <span className="num">
                        {" "}
                        · {o.filledKwh.toFixed(3)} {labels.filled}
                      </span>
                    )}
                    {o.rejectReason && <> · {o.rejectReason}</>}
                  </div>
                  <div className="text-[12px] text-muted">
                    <span className="num">
                      {o.intervalStart
                        ? formatInterval(o.intervalStart, intervalMinutes)
                        : labels.spot}
                    </span>
                    {o.reservedFiat > 0 && (
                      <span className="num">
                        {" "}
                        · {labels.reserved} {o.reservedFiat.toFixed(2)} {currency}
                      </span>
                    )}
                  </div>
                  {open && delivering && (
                    <div className="text-[12px] text-muted">{labels.delivering}</div>
                  )}
                </div>
                {open && !delivering && (
                  <CancelOrderButton orderId={o.id} label={labels.cancel} />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
