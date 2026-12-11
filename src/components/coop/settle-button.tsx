"use client";

// §21 — доисполнить расклад: платятся только неоплаченные строки, поэтому
// повтор доплачивает остаток и никогда не платит дважды.

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { settlePayoutAction } from "@/app/[locale]/me/coop/[id]/chair/actions";

export function SettleButton({
  coopId,
  payoutId,
  label,
}: {
  coopId: string;
  payoutId: string;
  label: string;
}) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const sent = useRef(false);
  const router = useRouter();

  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        disabled={pending || sent.current}
        data-testid={`settle-${payoutId}`}
        onClick={() => {
          setError(null);
          sent.current = true;
          startTransition(async () => {
            const r = await settlePayoutAction({ coopId, payoutId });
            if (r.ok) router.refresh();
            else {
              sent.current = false;
              setError(r.formError);
            }
          });
        }}
        className="rounded border border-accent px-2 py-1 text-[12px] text-accent hover:bg-accent/10 disabled:opacity-40"
      >
        {label}
      </button>
      {error && <span className="text-[12px] text-down">{error}</span>}
    </span>
  );
}
