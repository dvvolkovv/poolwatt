"use client";

// Заявка на подписку аналитики (этап 5, часть «в»). Кнопки «купить» здесь нет
// намеренно: эквайринга нет, и покупку изображать нельзя.

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { requestAnalyticsAction } from "@/app/[locale]/me/analytics/actions";

export type RequestLabels = {
  title: string;
  intro: string;
  plan: string;
  note: string;
  notePlaceholder: string;
  submit: string;
  sending: string;
};

export function AnalyticsRequestForm({
  plans,
  planLabels,
  labels,
}: {
  plans: string[];
  planLabels: Record<string, string>;
  labels: RequestLabels;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [formError, setFormError] = useState<string | null>(null);

  async function onSubmit(formData: FormData) {
    setFormError(null);
    const note = String(formData.get("note") ?? "").trim();
    const result = await requestAnalyticsAction({
      plan: String(formData.get("plan") ?? ""),
      note: note === "" ? null : note,
    });
    if (!result.ok) {
      setFormError(result.formError);
      return;
    }
    startTransition(() => router.refresh());
  }

  const field =
    "w-full rounded-md border border-hairline bg-card px-3 py-2 text-[15px] focus:outline-none focus:ring-1 focus:ring-accent";

  return (
    <form
      action={(formData) => void onSubmit(formData)}
      className="rounded-lg border border-hairline bg-card p-6 space-y-4 max-w-2xl"
    >
      <div>
        <h2 className="text-[18px] font-semibold">{labels.title}</h2>
        <p className="text-muted text-[13px] font-light mt-1">{labels.intro}</p>
      </div>

      <label className="block text-[13px]">
        <span className="text-muted">{labels.plan}</span>
        <select name="plan" defaultValue={plans[1] ?? plans[0]} className={`${field} mt-1`}>
          {plans.map((plan) => (
            <option key={plan} value={plan}>
              {planLabels[plan] ?? plan}
            </option>
          ))}
        </select>
      </label>

      <label className="block text-[13px]">
        <span className="text-muted">{labels.note}</span>
        <textarea
          name="note"
          rows={3}
          maxLength={2000}
          placeholder={labels.notePlaceholder}
          className={`${field} mt-1`}
        />
      </label>

      {formError ? <p className="text-[13px] text-down">{formError}</p> : null}

      <button
        type="submit"
        disabled={pending}
        className="rounded-full bg-accent px-5 py-2 text-[14px] text-bg disabled:opacity-60"
      >
        {pending ? labels.sending : labels.submit}
      </button>
    </form>
  );
}
