"use client";

// §21 — созыв собрания: вопрос, варианты и день, когда голосование закроется.
// Один член — один голос, поэтому паи здесь ни при чём: это решает `castBallot`.

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  closeMeetingAction,
  openMeetingAction,
} from "@/app/[locale]/me/coop/[id]/chair/actions";

export function MeetingForm({
  coopId,
  labels,
}: {
  coopId: string;
  labels: { question: string; options: string[] | string; closesAt: string; open: string };
}) {
  const [question, setQuestion] = useState("");
  const [options, setOptions] = useState("");
  const [closesAt, setClosesAt] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  const parsedOptions = options
    .split("\n")
    .map((o) => o.trim())
    .filter((o) => o.length > 0);
  const valid = question.trim().length >= 3 && parsedOptions.length >= 2 && closesAt !== "";

  return (
    <form
      className="space-y-2"
      data-testid="meeting-form"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        startTransition(async () => {
          const r = await openMeetingAction({
            coopId,
            question,
            options: parsedOptions,
            // Конец дня: голосование, закрытое «сегодня», должно продержаться
            // этот день, а не закрыться в полночь перед ним.
            closesAt: new Date(`${closesAt}T23:59:00Z`).toISOString(),
          });
          if (r.ok) {
            setQuestion("");
            setOptions("");
            setClosesAt("");
            router.refresh();
          } else {
            setError(r.formError);
          }
        });
      }}
    >
      <input
        value={question}
        onChange={(e) => setQuestion(e.target.value)}
        placeholder={labels.question}
        aria-label={labels.question}
        data-testid="meeting-question"
        className="w-full rounded border border-hairline bg-transparent px-2 py-1.5 text-sm text-foreground"
      />
      <textarea
        value={options}
        onChange={(e) => setOptions(e.target.value)}
        placeholder={typeof labels.options === "string" ? labels.options : ""}
        aria-label={typeof labels.options === "string" ? labels.options : "options"}
        rows={3}
        data-testid="meeting-options"
        className="w-full rounded border border-hairline bg-transparent px-2 py-1.5 text-sm text-foreground"
      />
      <div className="flex flex-wrap items-center gap-3">
        <label className="flex items-center gap-2 text-[12px] text-muted">
          {labels.closesAt}
          <input
            type="date"
            value={closesAt}
            onChange={(e) => setClosesAt(e.target.value)}
            data-testid="meeting-closes"
            className="rounded border border-hairline bg-transparent px-2 py-1 text-sm text-foreground"
          />
        </label>
        <button
          type="submit"
          disabled={pending || !valid}
          data-testid="meeting-open"
          className="rounded border border-accent px-3 py-1 text-[13px] text-accent hover:bg-accent/10 disabled:opacity-50"
        >
          {labels.open}
        </button>
      </div>
      {error && (
        <p className="text-[13px] text-down" data-testid="meeting-error">
          {error}
        </p>
      )}
    </form>
  );
}

export function CloseMeetingButton({
  coopId,
  voteId,
  label,
}: {
  coopId: string;
  voteId: string;
  label: string;
}) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        disabled={pending}
        data-testid={`close-${voteId}`}
        onClick={() => {
          setError(null);
          startTransition(async () => {
            const r = await closeMeetingAction({ coopId, voteId });
            if (r.ok) router.refresh();
            else setError(r.formError);
          });
        }}
        className="rounded border border-hairline px-2 py-1 text-[12px] hover:bg-foreground/5 disabled:opacity-40"
      >
        {label}
      </button>
      {error && <span className="text-[12px] text-down">{error}</span>}
    </span>
  );
}
