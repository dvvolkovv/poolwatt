"use client";

// Графа кэшбэка в кабинете продавца (решение владельца 2026-12-19): ставка по
// номенклатуре продукта и ступени «для заинтересованности».
//
// Ступени набираются строками «от объёма — столько процентов». Первая строка
// нарочно закреплена на нуле и порог у неё не правится: ставка, начинающаяся
// со ста киловатт-часов, оставила бы без кэшбэка всякую покупку меньше, а
// продавец был бы уверен, что кэшбэк у него есть.
//
// Новая ставка не правит старую, а издаётся новой версией — об этом на форме
// написано прямо, потому что это единственное, что продавцу важно понимать:
// уже обещанный кэшбэк задним числом не меняется.

import { useState, useTransition } from "react";

export type OfferFormLabels = {
  nomenclature: string;
  nomenclatureNames: Record<string, string>;
  levels: string;
  fromVolume: string;
  ratePct: string;
  addLevel: string;
  removeLevel: string;
  note: string;
  submit: string;
  versioned: string;
  saved: string;
};

export type OfferDraftLevel = { minVolumeKwh: string; ratePct: string };

export function OfferForm({
  nomenclatures,
  initialNomenclature,
  initialLevels,
  labels,
  action,
}: {
  nomenclatures: readonly string[];
  initialNomenclature: string;
  initialLevels: OfferDraftLevel[];
  labels: OfferFormLabels;
  action: (form: FormData) => Promise<{ ok: boolean; error?: string }>;
}) {
  const [levels, setLevels] = useState<OfferDraftLevel[]>(
    initialLevels.length ? initialLevels : [{ minVolumeKwh: "0", ratePct: "" }],
  );
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, startTransition] = useTransition();

  function set(index: number, patch: Partial<OfferDraftLevel>) {
    setLevels((rows) => rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  }

  async function submit(form: FormData) {
    setError(null);
    setSaved(false);
    form.set("levels", JSON.stringify(levels));
    const out = await action(form);
    if (out.ok) {
      setSaved(true);
      startTransition(() => undefined);
      return;
    }
    setError(out.error ?? "");
  }

  const FIELD = "text-[11px] uppercase tracking-[0.18em] text-muted";
  const INPUT =
    "mt-1 w-full rounded-lg border border-hairline bg-card-alt px-3 py-2 text-[15px]";

  return (
    <form action={(fd) => void submit(fd)} className="mt-4 max-w-xl">
      <label className="block">
        <span className={FIELD}>{labels.nomenclature}</span>
        <select name="nomenclature" defaultValue={initialNomenclature} className={INPUT}>
          {nomenclatures.map((code) => (
            <option key={code} value={code}>
              {labels.nomenclatureNames[code] ?? code}
            </option>
          ))}
        </select>
      </label>

      <div className="mt-4">
        <span className={FIELD}>{labels.levels}</span>
        <div className="mt-2 space-y-2">
          {levels.map((level, index) => (
            <div key={index} className="flex items-end gap-2">
              <label className="flex-1">
                <span className="text-[11px] text-muted">{labels.fromVolume}</span>
                <input
                  className={INPUT}
                  inputMode="decimal"
                  value={level.minVolumeKwh}
                  readOnly={index === 0}
                  onChange={(e) => set(index, { minVolumeKwh: e.target.value })}
                />
              </label>
              <label className="flex-1">
                <span className="text-[11px] text-muted">{labels.ratePct}</span>
                <input
                  className={INPUT}
                  inputMode="decimal"
                  value={level.ratePct}
                  onChange={(e) => set(index, { ratePct: e.target.value })}
                />
              </label>
              {index > 0 && (
                <button
                  type="button"
                  onClick={() => setLevels((rows) => rows.filter((_, i) => i !== index))}
                  className="mb-1 rounded-lg border border-hairline px-3 py-2 text-[13px]"
                >
                  {labels.removeLevel}
                </button>
              )}
            </div>
          ))}
        </div>
        <button
          type="button"
          onClick={() => setLevels((rows) => [...rows, { minVolumeKwh: "", ratePct: "" }])}
          className="mt-2 rounded-lg border border-hairline px-3 py-2 text-[13px]"
        >
          {labels.addLevel}
        </button>
      </div>

      <label className="mt-4 block">
        <span className={FIELD}>{labels.note}</span>
        <input name="note" className={INPUT} />
      </label>

      <p className="mt-3 text-[12px] leading-snug text-muted">{labels.versioned}</p>

      <button
        type="submit"
        disabled={pending}
        className="mt-3 rounded-xl bg-accent px-4 py-2.5 text-[15px] font-medium text-black disabled:opacity-40"
        data-testid="cashback-offer-submit"
      >
        {labels.submit}
      </button>

      {saved && <p className="mt-3 text-[13px] text-muted">{labels.saved}</p>}
      {error && (
        <p className="mt-3 text-[13px] leading-snug text-muted" data-testid="cashback-offer-error">
          {error}
        </p>
      )}
    </form>
  );
}
