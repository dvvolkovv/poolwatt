"use client";

// Кнопка «купить лот» на доске. Ключ идемпотентности заводится один раз на
// намерение — на первый показ строки, — поэтому двойное нажатие и повтор после
// сбоя сети покупают тот же лот, а не два.

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { buyLotAction } from "@/app/[locale]/wholesale/actions";

export function BuyLotButton({
  lotId,
  labels,
}: {
  lotId: string;
  labels: { buy: string; working: string; purpose: string };
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [purpose, setPurpose] = useState("");
  const [intentKey] = useState(
    () => `${lotId}:${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`,
  );

  async function buy() {
    setError(null);
    setBusy(true);
    const result = await buyLotAction({
      lotId,
      purpose: purpose.trim() === "" ? null : purpose.trim(),
      intentKey,
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.formError);
      return;
    }
    startTransition(() => router.refresh());
  }

  return (
    <div className="flex flex-col items-end gap-1">
      <input
        type="text"
        name="purpose"
        value={purpose}
        onChange={(e) => setPurpose(e.target.value)}
        placeholder={labels.purpose}
        className="w-36 rounded-md border border-hairline bg-card px-2 py-1 text-[12px]"
      />
      <button
        type="button"
        data-testid={`lot-buy-${lotId}`}
        disabled={busy || pending}
        onClick={() => void buy()}
        className="rounded-full bg-accent px-4 py-1.5 text-[13px] text-bg disabled:opacity-60"
      >
        {busy ? labels.working : labels.buy}
      </button>
      {error ? <span className="text-down text-[12px] max-w-[22ch]">{error}</span> : null}
    </div>
  );
}
