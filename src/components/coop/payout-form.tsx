"use client";

// §21 — выплата доли членам: период, сумма, и расклад **до** нажатия.
//
// Предпросмотр не украшение: сумма делится по паям, и председатель должен
// увидеть, кто сколько получит, и хватает ли в кассе, прежде чем деньги
// уйдут. Ключ идемпотентности рождается на одно намерение — двойное нажатие
// выплачивает один раз (§15).

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  createPayoutAction,
  previewPayoutAction,
} from "@/app/[locale]/me/coop/[id]/chair/actions";
import type { PayoutPreview } from "@/lib/exchange/coop-payout-service";
import { newRequestKey } from "@/lib/request-key";

type Labels = {
  month: string;
  amount: string;
  note: string;
  preview: string;
  pay: string;
  treasury: string;
  shortfall: string;
  willReceive: string;
  shares: string;
  done: string;
};

/** Первый и последний день месяца в ISO — период выплаты (§21). */
function monthRange(month: string): { start: string; end: string } | null {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) return null;
  const year = Number(match[1]);
  const index = Number(match[2]) - 1;
  if (index < 0 || index > 11) return null;
  return {
    start: new Date(Date.UTC(year, index, 1)).toISOString(),
    end: new Date(Date.UTC(year, index + 1, 1)).toISOString(),
  };
}

export function PayoutForm({
  coopId,
  currency,
  defaultMonth,
  labels,
}: {
  coopId: string;
  currency: string;
  defaultMonth: string;
  labels: Labels;
}) {
  const [month, setMonth] = useState(defaultMonth);
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [preview, setPreview] = useState<PayoutPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const requestKey = useRef(newRequestKey());

  const amountNum = Number(amount.replace(",", "."));
  const valid = Number.isFinite(amountNum) && amountNum > 0 && monthRange(month) !== null;

  function showPreview() {
    setError(null);
    setDone(false);
    startTransition(async () => {
      const r = await previewPayoutAction({ coopId, amount: amountNum });
      if (r.ok) setPreview(r.preview);
      else setError(r.formError);
    });
  }

  function pay() {
    const range = monthRange(month);
    if (!range) return;
    setError(null);
    startTransition(async () => {
      const r = await createPayoutAction({
        coopId,
        periodStart: range.start,
        periodEnd: range.end,
        amount: amountNum,
        note: note.trim() === "" ? null : note,
        idempotencyKey: requestKey.current,
      });
      if (r.ok) {
        requestKey.current = newRequestKey();
        setPreview(null);
        setAmount("");
        setNote("");
        setDone(true);
        router.refresh();
      } else {
        setError(r.formError);
      }
    });
  }

  return (
    <div className="space-y-3" data-testid="payout-form">
      <div className="flex flex-wrap gap-2">
        <label className="flex flex-col gap-1 text-[12px] text-muted">
          {labels.month}
          <input
            type="month"
            value={month}
            onChange={(e) => {
              setMonth(e.target.value);
              setPreview(null);
            }}
            data-testid="payout-month"
            className="rounded border border-hairline bg-transparent px-2 py-1.5 text-sm text-foreground"
          />
        </label>
        <label className="flex flex-col gap-1 text-[12px] text-muted">
          {`${labels.amount}, ${currency}`}
          <input
            inputMode="decimal"
            value={amount}
            onChange={(e) => {
              setAmount(e.target.value);
              setPreview(null);
            }}
            data-testid="payout-amount"
            className="num w-32 rounded border border-hairline bg-transparent px-2 py-1.5 text-sm text-foreground"
          />
        </label>
        <label className="flex flex-1 flex-col gap-1 text-[12px] text-muted">
          {labels.note}
          <input
            value={note}
            onChange={(e) => setNote(e.target.value)}
            data-testid="payout-note"
            className="rounded border border-hairline bg-transparent px-2 py-1.5 text-sm text-foreground"
          />
        </label>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={showPreview}
          disabled={pending || !valid}
          data-testid="payout-preview"
          className="rounded border border-hairline px-3 py-1 text-[13px] hover:bg-foreground/5 disabled:opacity-50"
        >
          {labels.preview}
        </button>
        <button
          type="button"
          onClick={pay}
          disabled={pending || !valid || preview === null || preview.shortfall > 0}
          data-testid="payout-submit"
          className="rounded border border-accent px-3 py-1 text-[13px] text-accent hover:bg-accent/10 disabled:opacity-50"
        >
          {labels.pay}
        </button>
      </div>

      {preview && (
        <div className="rounded border border-hairline p-3 text-sm" data-testid="payout-preview-rows">
          <p className="mb-2 text-[12px] text-muted">
            {labels.treasury}:{" "}
            <span className="num">
              {preview.treasuryAvailable.toFixed(2)} {preview.currency}
            </span>
            {preview.shortfall > 0 && (
              <>
                {" · "}
                <span className="num text-down" data-testid="payout-shortfall">
                  {labels.shortfall} {preview.shortfall.toFixed(2)} {preview.currency}
                </span>
              </>
            )}
          </p>
          <ul className="divide-y divide-hairline">
            {preview.rows.map((row) => (
              <li key={row.memberId} className="flex items-baseline justify-between gap-3 py-1.5">
                <span>{row.username}</span>
                <span className="text-[12px] text-muted">
                  <span className="num">{row.shares}</span> {labels.shares} ·{" "}
                  <span className="num">
                    {row.amount.toFixed(2)} {preview.currency}
                  </span>
                </span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[12px] text-muted">
            {labels.willReceive}:{" "}
            <span className="num">
              {preview.allocated.toFixed(2)} {preview.currency}
            </span>
          </p>
        </div>
      )}

      {done && (
        <p className="text-[13px] text-accent" data-testid="payout-done">
          {labels.done}
        </p>
      )}
      {error && (
        <p className="text-[13px] text-down" data-testid="payout-error">
          {error}
        </p>
      )}
    </div>
  );
}
