"use client";

// Две кнопки сверки роуминга — прогон по перечню чужой стороны и закрытие
// периода. Вся проверка прав и вся запись в журнал — на сервере, в
// `actions.ts`; здесь только ввод и ответ словами.

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import {
  closeRoamingReconciliation,
  runRoamingReconciliation,
} from "@/app/[locale]/admin/emsp/reconciliation/actions";

const FIELD = "mb-1 block text-[11px] uppercase tracking-[0.14em] text-muted";
const INPUT = "w-full rounded border border-hairline bg-bg px-2 py-1 text-sm";
const BUTTON =
  "rounded border border-hairline px-3 py-1.5 text-[13px] hover:border-accent disabled:opacity-50";

export function ReconcileRunForm({
  labels,
}: {
  labels: {
    kind: string;
    kindDaily: string;
    kindMonthly: string;
    start: string;
    list: string;
    run: string;
    running: string;
    ranOk: string;
  };
}) {
  const router = useRouter();
  const [kind, setKind] = useState<"DAILY_CDR" | "MONTHLY_INVOICE">("DAILY_CDR");
  const [periodStart, setPeriodStart] = useState("");
  const [theirList, setTheirList] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [bad, setBad] = useState(false);
  const [, startTransition] = useTransition();

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    const result = await runRoamingReconciliation({ kind, periodStart, theirList });
    setBusy(false);

    if (!result.ok) {
      setBad(true);
      setMessage(result.error);
      return;
    }
    setBad(result.diffCount > 0);
    setMessage(labels.ranOk.replace("{diffCount}", String(result.diffCount)));
    startTransition(() => router.refresh());
  }

  return (
    <form onSubmit={onSubmit} className="max-w-[40rem] space-y-3" data-testid="recon-run-form">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <label>
          <span className={FIELD}>{labels.kind}</span>
          <select
            className={INPUT}
            value={kind}
            onChange={(e) => setKind(e.target.value as "DAILY_CDR" | "MONTHLY_INVOICE")}
          >
            <option value="DAILY_CDR">{labels.kindDaily}</option>
            <option value="MONTHLY_INVOICE">{labels.kindMonthly}</option>
          </select>
        </label>
        <label>
          <span className={FIELD}>{labels.start}</span>
          <input
            type="date"
            required
            className={INPUT}
            value={periodStart}
            onChange={(e) => setPeriodStart(e.target.value)}
          />
        </label>
      </div>
      <label className="block">
        <span className={FIELD}>{labels.list}</span>
        <textarea
          required
          rows={6}
          className={`${INPUT} font-mono`}
          placeholder={"CDR-1;15.80\nCDR-2;9,50"}
          value={theirList}
          onChange={(e) => setTheirList(e.target.value)}
        />
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={busy} className={BUTTON}>
          {busy ? labels.running : labels.run}
        </button>
        {message && (
          <span
            data-testid="recon-run-message"
            className={`text-[13px] ${bad ? "text-red-400" : "text-muted"}`}
          >
            {message}
          </span>
        )}
      </div>
    </form>
  );
}

export function ReconcileCloseButton({
  periodId,
  labels,
}: {
  periodId: string;
  labels: { close: string; closing: string };
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  async function onClick() {
    setBusy(true);
    setError(null);
    const result = await closeRoamingReconciliation(periodId);
    setBusy(false);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    startTransition(() => router.refresh());
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button
        type="button"
        onClick={onClick}
        disabled={busy}
        className={BUTTON}
        data-testid="recon-close"
      >
        {busy ? labels.closing : labels.close}
      </button>
      {error && <span className="text-[12px] text-red-400">{error}</span>}
    </span>
  );
}
