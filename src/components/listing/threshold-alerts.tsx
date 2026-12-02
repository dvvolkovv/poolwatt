"use client";

// §30 «Уведомления» — пороги цены в зоне и заряда накопителя на пульте.
//
// Рядом с аварийными сигналами нарочно: §30 перечисляет и то и другое одним
// списком, и человек, который пришёл смотреть, что ему скажут, должен найти
// всё в одном месте.

import { useState, useTransition } from "react";
import {
  addThreshold,
  removeThreshold,
} from "@/app/[locale]/me/listing/[companyId]/assets/[assetId]/actions";

export type ThresholdRow = {
  id: string;
  kind:
    | "PRICE_ABOVE"
    | "PRICE_BELOW"
    | "SOC_ABOVE"
    | "SOC_BELOW"
    | "GENERATION_BELOW_FORECAST";
  threshold: string;
  /** Зона или имя объекта — что именно измеряется. */
  subject: string;
  firing: boolean;
  lastFiredAt: string | null;
};

export type ThresholdLabels = {
  title: string;
  help: string;
  none: string;
  add: string;
  remove: string;
  firing: string;
  lastFired: string;
  kind: Record<ThresholdRow["kind"], string>;
  unitPrice: string;
  unitPercent: string;
};

export function ThresholdAlerts({
  rules,
  zoneId,
  assetId,
  hasStorage,
  hasForecast,
  labels,
}: {
  rules: ThresholdRow[];
  zoneId: string;
  assetId: string;
  hasStorage: boolean;
  /** §30 «ниже прогноза» — только там, где прогноз вообще бывает (§5). */
  hasForecast: boolean;
  labels: ThresholdLabels;
}) {
  const [kind, setKind] = useState<ThresholdRow["kind"]>("PRICE_ABOVE");
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const kinds: ThresholdRow["kind"][] = [
    "PRICE_ABOVE",
    "PRICE_BELOW",
    ...(hasStorage ? (["SOC_ABOVE", "SOC_BELOW"] as const) : []),
    ...(hasForecast ? (["GENERATION_BELOW_FORECAST"] as const) : []),
  ];
  const isPrice = kind === "PRICE_ABOVE" || kind === "PRICE_BELOW";

  function submit() {
    setError(null);
    const threshold = Number(value.replace(",", "."));
    if (!Number.isFinite(threshold)) return;
    start(async () => {
      const result = await addThreshold(
        isPrice ? { kind, zoneId, threshold } : { kind, assetId, threshold },
      );
      if (!result.ok) setError(result.formError ?? "—");
      else setValue("");
    });
  }

  return (
    <div data-testid="threshold-alerts">
      <h2 className="mb-1 text-[13px] uppercase tracking-[0.14em] text-muted">
        {labels.title}
      </h2>
      <p className="mb-3 text-[13px] text-muted">{labels.help}</p>

      <ul className="divide-y divide-hairline text-sm">
        {rules.length === 0 && <li className="py-2 text-muted">{labels.none}</li>}
        {rules.map((rule) => (
          <li key={rule.id} className="flex items-center justify-between gap-3 py-2">
            <span>
              {labels.kind[rule.kind]}{" "}
              <span className="num">{rule.threshold}</span>{" "}
              <span className="text-muted">
                {rule.kind.startsWith("PRICE") ? labels.unitPrice : labels.unitPercent}
              </span>
              <span className="text-muted"> · {rule.subject}</span>
              {rule.firing && (
                <span className="ml-2 text-[12px] text-down">{labels.firing}</span>
              )}
              {rule.lastFiredAt && (
                <span className="ml-2 num text-[12px] text-muted">
                  {labels.lastFired} {rule.lastFiredAt.slice(0, 16).replace("T", " ")}
                </span>
              )}
            </span>
            <button
              type="button"
              disabled={pending}
              onClick={() =>
                start(async () => {
                  const result = await removeThreshold(rule.id);
                  if (!result.ok) setError(result.formError ?? "—");
                })
              }
              className="min-h-[44px] text-[12px] uppercase tracking-[0.14em] text-muted hover:text-foreground"
            >
              {labels.remove}
            </button>
          </li>
        ))}
      </ul>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <select
          aria-label={labels.title}
          value={kind}
          onChange={(e) => setKind(e.target.value as ThresholdRow["kind"])}
          className="rounded border border-hairline bg-card px-2 py-2 text-[13px]"
        >
          {kinds.map((k) => (
            <option key={k} value={k}>
              {labels.kind[k]}
            </option>
          ))}
        </select>
        <input
          name="threshold"
          inputMode="decimal"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder={isPrice ? "0.2000" : "90"}
          className="num w-[110px] rounded border border-hairline bg-card px-2 py-2 text-[13px]"
        />
        <span className="text-[12px] text-muted">
          {isPrice ? labels.unitPrice : labels.unitPercent}
        </span>
        <button
          type="button"
          onClick={submit}
          disabled={pending || value.trim() === ""}
          className="min-h-[44px] rounded-full bg-accent px-4 text-[12px] font-semibold uppercase tracking-[0.14em] text-accent-foreground disabled:opacity-60"
        >
          {labels.add}
        </button>
      </div>

      {error && <p className="mt-2 text-[13px] text-down">{error}</p>}
    </div>
  );
}
