"use client";

// Карточка объекта по шаблону его типа (этап 0 единого ТЗ). Поля приходят из
// `CardTemplate`, а не из кода: добавили поле в админке — форма его показывает
// в тот же заход, без выкладки.

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { saveCard } from "@/app/[locale]/me/listing/[companyId]/assets/actions";

export type CardFieldView = {
  key: string;
  label: string;
  valueType: "TEXT" | "NUMBER" | "INTEGER" | "BOOLEAN" | "SELECT";
  unit?: string | null;
  options?: string[];
  required?: boolean;
};

export type CardFieldLabels = {
  title: string;
  intro: string;
  empty: string;
  save: string;
  saving: string;
  saved: string;
  yes: string;
  no: string;
  notChosen: string;
  errors: Record<string, string>;
};

export function AssetCardFields({
  assetId,
  fields,
  values,
  labels,
}: {
  assetId: string;
  fields: CardFieldView[];
  values: Record<string, string | number | boolean>;
  labels: CardFieldLabels;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  if (fields.length === 0) {
    return (
      <div>
        <h2 className="mb-1 text-[16px] font-semibold">{labels.title}</h2>
        <p className="text-[13px] text-muted">{labels.empty}</p>
      </div>
    );
  }

  async function onSubmit(formData: FormData) {
    setFieldErrors({});
    setFormError(null);
    setSaved(false);

    const payload: Record<string, string> = {};
    for (const field of fields) {
      const raw = formData.get(field.key);
      payload[field.key] =
        field.valueType === "BOOLEAN"
          ? raw === null
            ? "false"
            : "true"
          : String(raw ?? "");
    }

    const result = await saveCard(assetId, payload);
    if (!result.ok) {
      setFieldErrors(result.fieldErrors ?? {});
      setFormError(result.formError ?? null);
      return;
    }
    setSaved(true);
    startTransition(() => router.refresh());
  }

  return (
    <div>
      <h2 className="mb-1 text-[16px] font-semibold">{labels.title}</h2>
      <p className="mb-4 max-w-[70ch] text-[13px] text-muted">{labels.intro}</p>

      <form action={onSubmit} className="max-w-[46rem]" data-testid="asset-card-form">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {fields.map((field) => {
            const error = fieldErrors[field.key];
            const stored = values[field.key];
            return (
              <label key={field.key} className="block text-[13px]">
                <span className="mb-1 block text-muted">
                  {field.label}
                  {field.unit ? `, ${field.unit}` : ""}
                  {field.required ? " *" : ""}
                </span>

                {field.valueType === "BOOLEAN" ? (
                  <span className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      name={field.key}
                      defaultChecked={stored === true}
                      className="h-4 w-4"
                    />
                    <span className="text-muted">
                      {stored === true ? labels.yes : labels.no}
                    </span>
                  </span>
                ) : field.valueType === "SELECT" ? (
                  <select
                    name={field.key}
                    defaultValue={typeof stored === "string" ? stored : ""}
                    className="w-full rounded border border-hairline bg-transparent px-3 py-2"
                  >
                    <option value="">{labels.notChosen}</option>
                    {(field.options ?? []).map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    name={field.key}
                    inputMode={field.valueType === "TEXT" ? undefined : "decimal"}
                    defaultValue={stored === undefined ? "" : String(stored)}
                    className={`num w-full rounded border bg-transparent px-3 py-2 ${
                      error ? "border-red-500" : "border-hairline"
                    }`}
                  />
                )}

                {error && (
                  <span className="mt-1 block text-[12px] text-red-400">
                    {labels.errors[error] ?? error}
                  </span>
                )}
              </label>
            );
          })}
        </div>

        {formError && (
          <p className="mt-3 text-[13px] text-red-400">{formError}</p>
        )}

        <div className="mt-4 flex items-center gap-3">
          <button
            type="submit"
            disabled={pending}
            className="rounded border border-accent px-4 py-2 text-sm text-accent hover:bg-accent/10 disabled:opacity-50"
          >
            {pending ? labels.saving : labels.save}
          </button>
          {saved && <span className="text-[13px] text-emerald-400">{labels.saved}</span>}
        </div>
      </form>
    </div>
  );
}
