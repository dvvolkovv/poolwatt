"use client";

// Экран 2 единого ТЗ — фильтры карты станций партнёров: тип разъёма,
// мощность, только свободные, сеть CPO, оплата в PLWT.
//
// Список стандартов берётся из того же места, что и разбор адреса
// (`driver-filters.ts` → `plugs.ts`): второго перечня разъёмов в коде не
// появляется, иначе водитель фильтровал бы по разъёму, которого в каталоге не
// бывает.

import { useState } from "react";
import {
  DRIVER_STANDARDS,
  type DriverFilters,
} from "@/lib/emsp/driver-filters";

export type RoamingFilterLabels = {
  filters: string;
  apply: string;
  reset: string;
  connector: string;
  power: string;
  powerFrom: string;
  powerTo: string;
  freeOnly: string;
  operator: string;
  payPlwt: string;
  payPlwtClosed: string;
};

const EMPTY: DriverFilters = {
  standards: [],
  powerMin: null,
  powerMax: null,
  availableOnly: false,
  operators: [],
  payPlwt: false,
};

const FIELD = "text-[12px] uppercase tracking-[0.16em] text-muted";
const INPUT =
  "mt-1 w-full rounded-lg border border-hairline bg-card-alt px-3 py-2.5 text-[15px]";

export function RoamingFilterSheet({
  initial,
  labels,
  plwtOpen,
  onApply,
  onClose,
}: {
  initial: DriverFilters;
  labels: RoamingFilterLabels;
  /** Открыто ли удержание PLWT: закрыто — условие честно предупреждает. */
  plwtOpen: boolean;
  onApply: (next: DriverFilters) => void;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState<DriverFilters>(initial);

  function set<K extends keyof DriverFilters>(key: K, value: DriverFilters[K]) {
    setDraft((d) => ({ ...d, [key]: value }));
  }

  function power(value: string): number | null {
    const n = Number(value);
    return value !== "" && Number.isFinite(n) && n > 0 ? n : null;
  }

  function toggleStandard(standard: string) {
    setDraft((d) => ({
      ...d,
      standards: d.standards.includes(standard)
        ? d.standards.filter((x) => x !== standard)
        : [...d.standards, standard],
    }));
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end bg-black/60"
      onClick={onClose}
      data-testid="roaming-filter-sheet"
    >
      <div
        className="max-h-[85dvh] w-full overflow-y-auto rounded-t-2xl border-t border-hairline bg-card p-4 pb-[max(1rem,env(safe-area-inset-bottom))]"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 className="text-[17px] font-semibold">{labels.filters}</h2>

        <div className="mt-4">
          <span className={FIELD}>{labels.connector}</span>
          <div className="mt-2 flex flex-wrap gap-2">
            {DRIVER_STANDARDS.map((standard) => (
              <button
                key={standard}
                type="button"
                onClick={() => toggleStandard(standard)}
                className={`rounded-full border px-3 py-1.5 text-[13px] ${
                  draft.standards.includes(standard)
                    ? "border-accent text-accent"
                    : "border-hairline text-muted"
                }`}
              >
                {standard}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-3">
          <label>
            <span className={FIELD}>
              {labels.power} — {labels.powerFrom}
            </span>
            <input
              className={INPUT}
              inputMode="decimal"
              defaultValue={draft.powerMin ?? ""}
              onChange={(e) => set("powerMin", power(e.target.value))}
            />
          </label>
          <label>
            <span className={FIELD}>
              {labels.power} — {labels.powerTo}
            </span>
            <input
              className={INPUT}
              inputMode="decimal"
              defaultValue={draft.powerMax ?? ""}
              onChange={(e) => set("powerMax", power(e.target.value))}
            />
          </label>
        </div>

        <label className="mt-4 flex items-center gap-3">
          <input
            type="checkbox"
            checked={draft.availableOnly}
            onChange={(e) => set("availableOnly", e.target.checked)}
          />
          <span className="text-[15px]">{labels.freeOnly}</span>
        </label>

        <label className="mt-4 block">
          <span className={FIELD}>{labels.operator}</span>
          <input
            className={INPUT}
            placeholder="SK*ABC"
            defaultValue={draft.operators.join(",")}
            onChange={(e) =>
              set(
                "operators",
                e.target.value
                  .split(",")
                  .map((x) => x.trim())
                  .filter(Boolean),
              )
            }
          />
        </label>

        <label className="mt-4 flex items-center gap-3">
          <input
            type="checkbox"
            checked={draft.payPlwt}
            onChange={(e) => set("payPlwt", e.target.checked)}
          />
          <span className="text-[15px]">{labels.payPlwt}</span>
        </label>
        {draft.payPlwt && !plwtOpen && (
          <p className="mt-1.5 text-[12px] leading-snug text-muted">{labels.payPlwtClosed}</p>
        )}

        <div className="mt-5 flex gap-3">
          <button
            type="button"
            onClick={() => onApply(draft)}
            className="flex-1 rounded-xl bg-accent px-4 py-3 text-[15px] font-medium text-black"
          >
            {labels.apply}
          </button>
          <button
            type="button"
            onClick={() => onApply(EMPTY)}
            className="rounded-xl border border-hairline px-4 py-3 text-[15px]"
          >
            {labels.reset}
          </button>
        </div>
      </div>
    </div>
  );
}
