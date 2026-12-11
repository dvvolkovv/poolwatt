"use client";

// §21 — паи члена правит председатель. Паи выпускаются, а не выводятся из
// чего-то: доля не меняется от того, что пришёл ещё один член. Поэтому это
// запись числа, а прошлое значение уходит в журнал §16.11 и закрытые выплаты
// не переписывает — их расклад хранится, а не считается заново.

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { updateSharesAction } from "@/app/[locale]/me/coop/[id]/chair/actions";

export function SharesForm({
  coopId,
  memberId,
  shares,
  label,
}: {
  coopId: string;
  memberId: string;
  shares: number;
  label: string;
}) {
  const [value, setValue] = useState(String(shares));
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  const next = Number(value);
  const changed = Number.isInteger(next) && next >= 0 && next !== shares;

  return (
    <form
      className="flex items-center gap-2"
      data-testid={`shares-${memberId}`}
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        startTransition(async () => {
          const r = await updateSharesAction({ coopId, memberId, shares: next });
          if (r.ok) router.refresh();
          else setError(r.formError);
        });
      }}
    >
      <input
        inputMode="numeric"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        aria-label={label}
        className="num w-20 rounded border border-hairline bg-transparent px-2 py-1 text-sm text-foreground"
      />
      <button
        type="submit"
        disabled={pending || !changed}
        className="rounded border border-hairline px-2 py-1 text-[12px] hover:bg-foreground/5 disabled:opacity-40"
      >
        {label}
      </button>
      {error && <span className="text-[12px] text-down">{error}</span>}
    </form>
  );
}
