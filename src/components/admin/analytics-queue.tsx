"use client";

// Очередь заявок на аналитику: выдать на срок или отказать.

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { decideAnalyticsAction } from "@/app/[locale]/admin/analytics/actions";

export type QueueItem = {
  id: string;
  username: string;
  plan: string;
  planLabel: string;
  status: string;
  statusLabel: string;
  note: string | null;
  requestedAt: string;
  expiresAt: string | null;
};

export type QueueLabels = {
  empty: string;
  user: string;
  plan: string;
  status: string;
  requested: string;
  until: string;
  days: string;
  note: string;
  approve: string;
  reject: string;
  working: string;
};

export function AnalyticsQueue({
  rows,
  labels,
}: {
  rows: QueueItem[];
  labels: QueueLabels;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [days, setDays] = useState<Record<string, string>>({});

  // Поле срока можно стереть, и тогда `Number("")` — это ноль: служба
  // отвечала бы «не меньше единицы», хотя оператор просто ничего не вписал.
  // Пустое и несуразное значение читаются как срок по умолчанию.
  function termDays(id: string): number {
    const typed = Number(days[id] ?? "");
    return Number.isInteger(typed) && typed >= 1 && typed <= 3650 ? typed : 365;
  }

  async function decide(id: string, decision: "approve" | "reject") {
    setError(null);
    setBusy(id);
    const result = await decideAnalyticsAction({
      id,
      decision,
      days: decision === "approve" ? termDays(id) : null,
      note: null,
    });
    setBusy(null);
    if (!result.ok) {
      setError(result.formError);
      return;
    }
    startTransition(() => router.refresh());
  }

  if (rows.length === 0) {
    return <p className="text-muted text-[14px] font-light">{labels.empty}</p>;
  }

  const head = "px-4 py-3 font-medium text-[11px] uppercase tracking-[0.18em] text-muted";

  return (
    <div className="space-y-3">
      {error ? <p className="text-[13px] text-down">{error}</p> : null}
      <div className="rounded-lg border border-hairline bg-card overflow-x-auto">
        <table className="w-full text-left">
          <thead>
            <tr className="border-b border-hairline">
              <th className={head}>{labels.user}</th>
              <th className={head}>{labels.plan}</th>
              <th className={head}>{labels.status}</th>
              <th className={head}>{labels.requested}</th>
              <th className={head}>{labels.until}</th>
              <th className={head} />
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr
                key={row.id}
                data-testid={`analytics-row-${row.username}`}
                className="border-b border-hairline last:border-0 align-top"
              >
                <td className="px-4 py-3">
                  <div className="font-semibold">{row.username}</div>
                  {row.note ? (
                    <div className="text-[12px] text-muted max-w-[32ch]">
                      {labels.note}: {row.note}
                    </div>
                  ) : null}
                </td>
                <td className="px-4 py-3 text-[13px]">{row.planLabel}</td>
                <td className="px-4 py-3 text-[13px]">{row.statusLabel}</td>
                <td className="num px-4 py-3 text-[13px] whitespace-nowrap">
                  {row.requestedAt}
                </td>
                <td className="num px-4 py-3 text-[13px] whitespace-nowrap">
                  {row.expiresAt ?? "—"}
                </td>
                <td className="px-4 py-3">
                  {row.status === "REQUESTED" ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="text-[12px] text-muted">
                        {labels.days}
                        <input
                          type="number"
                          min={1}
                          max={3650}
                          value={days[row.id] ?? "365"}
                          onChange={(e) =>
                            setDays((prev) => ({ ...prev, [row.id]: e.target.value }))
                          }
                          className="num ml-2 w-20 rounded-md border border-hairline bg-card px-2 py-1"
                        />
                      </label>
                      <button
                        type="button"
                        data-testid={`analytics-approve-${row.username}`}
                        disabled={busy === row.id || pending}
                        onClick={() => void decide(row.id, "approve")}
                        className="rounded-full bg-accent px-4 py-1.5 text-[13px] text-bg disabled:opacity-60"
                      >
                        {busy === row.id ? labels.working : labels.approve}
                      </button>
                      <button
                        type="button"
                        data-testid={`analytics-reject-${row.username}`}
                        disabled={busy === row.id || pending}
                        onClick={() => void decide(row.id, "reject")}
                        className="rounded-full border border-hairline px-4 py-1.5 text-[13px] disabled:opacity-60"
                      >
                        {labels.reject}
                      </button>
                    </div>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
