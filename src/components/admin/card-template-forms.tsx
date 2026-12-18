"use client";

// Поля карточек по типам источника: что уже заведено и форма нового поля.

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import {
  addFieldAction,
  removeFieldAction,
} from "@/app/[locale]/admin/card-templates/actions";

export type TemplateRow = {
  id: string;
  key: string;
  label: string;
  valueType: string;
  unit: string | null;
  options: string[];
  required: boolean;
  position: number;
};

export type TemplateLabels = {
  add: string;
  adding: string;
  remove: string;
  key: string;
  label: string;
  valueType: string;
  unit: string;
  options: string;
  optionsHint: string;
  required: string;
  empty: string;
  typeNames: Record<string, string>;
};

const TYPES = ["TEXT", "NUMBER", "INTEGER", "BOOLEAN", "SELECT"] as const;

export function CardTemplateTable({
  kind,
  rows,
  labels,
}: {
  kind: string;
  rows: TemplateRow[];
  labels: TemplateLabels;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [valueType, setValueType] = useState<(typeof TYPES)[number]>("TEXT");
  const [formError, setFormError] = useState<string | null>(null);

  async function onAdd(formData: FormData) {
    setFormError(null);
    const result = await addFieldAction({
      kind,
      key: String(formData.get("key") ?? ""),
      label: String(formData.get("label") ?? ""),
      valueType,
      unit: String(formData.get("unit") ?? "").trim() || null,
      options: String(formData.get("options") ?? "")
        .split(",")
        .map((o) => o.trim())
        .filter(Boolean),
      required: formData.get("required") !== null,
    });
    if (!result.ok) {
      setFormError(result.formError);
      return;
    }
    startTransition(() => router.refresh());
  }

  async function onRemove(id: string) {
    setFormError(null);
    const result = await removeFieldAction(id);
    if (!result.ok) {
      setFormError(result.formError);
      return;
    }
    startTransition(() => router.refresh());
  }

  return (
    <div>
      {rows.length === 0 ? (
        <p className="mb-3 text-[13px] text-muted">{labels.empty}</p>
      ) : (
        <table className="mb-4 w-full text-[13px]" data-testid={`template-${kind}`}>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id} className="border-b border-hairline align-top">
                <td className="py-2 pr-4 font-mono text-[11px] text-muted">{row.key}</td>
                <td className="py-2 pr-4">
                  {row.label}
                  {row.unit ? `, ${row.unit}` : ""}
                  {row.required && <span className="text-amber-400"> *</span>}
                </td>
                <td className="py-2 pr-4 text-muted">
                  {labels.typeNames[row.valueType] ?? row.valueType}
                  {row.options.length > 0 && `: ${row.options.join(", ")}`}
                </td>
                <td className="py-2 text-right">
                  <button
                    type="button"
                    onClick={() => onRemove(row.id)}
                    disabled={pending}
                    className="text-[12px] text-muted underline hover:text-red-400 disabled:opacity-50"
                  >
                    {labels.remove}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      <form action={onAdd} className="flex flex-wrap items-end gap-3">
        <label className="text-[12px]">
          <span className="mb-1 block text-muted">{labels.key}</span>
          <input
            name="key"
            required
            className="w-40 rounded border border-hairline bg-transparent px-2 py-1 font-mono text-[12px]"
          />
        </label>
        <label className="text-[12px]">
          <span className="mb-1 block text-muted">{labels.label}</span>
          <input
            name="label"
            required
            className="w-56 rounded border border-hairline bg-transparent px-2 py-1"
          />
        </label>
        <label className="text-[12px]">
          <span className="mb-1 block text-muted">{labels.valueType}</span>
          <select
            value={valueType}
            onChange={(e) => setValueType(e.target.value as (typeof TYPES)[number])}
            className="rounded border border-hairline bg-transparent px-2 py-1"
          >
            {TYPES.map((type) => (
              <option key={type} value={type}>
                {labels.typeNames[type] ?? type}
              </option>
            ))}
          </select>
        </label>
        <label className="text-[12px]">
          <span className="mb-1 block text-muted">{labels.unit}</span>
          <input
            name="unit"
            className="w-24 rounded border border-hairline bg-transparent px-2 py-1"
          />
        </label>
        {valueType === "SELECT" && (
          <label className="text-[12px]">
            <span className="mb-1 block text-muted">{labels.options}</span>
            <input
              name="options"
              placeholder={labels.optionsHint}
              className="w-72 rounded border border-hairline bg-transparent px-2 py-1"
            />
          </label>
        )}
        <label className="flex items-center gap-2 text-[12px] text-muted">
          <input type="checkbox" name="required" className="h-4 w-4" />
          {labels.required}
        </label>
        <button
          type="submit"
          disabled={pending}
          className="rounded border border-accent px-3 py-1.5 text-[13px] text-accent hover:bg-accent/10 disabled:opacity-50"
        >
          {pending ? labels.adding : labels.add}
        </button>
      </form>

      {formError && <p className="mt-2 text-[12px] text-red-400">{formError}</p>}
    </div>
  );
}
