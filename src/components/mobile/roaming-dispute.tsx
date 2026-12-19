"use client";

// «Оспорить сумму» с чека роуминговой зарядки — критерий приёмки ТЗ «тикет с
// CDR ID; статус спора виден в истории».
//
// Номер записи оператора в форму не приходит: его берёт серверное действие из
// самого сеанса. Принять его от браузера значило бы позволить оспорить чужую
// сумму, подставив чужой номер.

import { useState } from "react";
import { useRouter } from "next/navigation";
import { disputeRoamingSession, type RoamingFailure } from "@/app/[locale]/app/roaming/actions";

export type RoamingDisputeLabels = {
  dispute: string;
  comment: string;
  submit: string;
  sent: string;
  failures: Partial<Record<RoamingFailure, string>>;
  failureFallback: string;
};

export function RoamingDisputeForm({
  sessionId,
  labels,
}: {
  sessionId: string;
  labels: RoamingDisputeLabels;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<RoamingFailure | null>(null);

  async function submit(formData: FormData) {
    setError(null);
    const out = await disputeRoamingSession(formData);
    if (out.ok) {
      setSent(true);
      router.refresh();
      return;
    }
    setError(out.code);
  }

  if (sent) {
    return (
      <p className="mt-4 text-[13px] text-muted" data-testid="roaming-dispute-sent">
        {labels.sent}
      </p>
    );
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="mt-4 w-full rounded-xl border border-hairline px-4 py-3 text-[15px]"
        data-testid="roaming-dispute-open"
      >
        {labels.dispute}
      </button>
    );
  }

  return (
    <form action={(fd) => void submit(fd)} className="mt-4">
      <input type="hidden" name="sessionId" value={sessionId} />
      <input type="hidden" name="reason" value="AMOUNT" />
      <label className="block">
        <span className="text-[12px] uppercase tracking-[0.16em] text-muted">
          {labels.comment}
        </span>
        <textarea
          name="comment"
          rows={3}
          className="mt-1 w-full rounded-lg border border-hairline bg-card-alt px-3 py-2.5 text-[15px]"
        />
      </label>
      <button
        type="submit"
        className="mt-3 w-full rounded-xl bg-accent px-4 py-3 text-[15px] font-medium text-black"
        data-testid="roaming-dispute-submit"
      >
        {labels.submit}
      </button>
      {error && (
        <p className="mt-3 text-[13px] leading-snug text-muted" data-testid="roaming-dispute-error">
          {labels.failures[error] ?? labels.failureFallback}
        </p>
      )}
    </form>
  );
}
