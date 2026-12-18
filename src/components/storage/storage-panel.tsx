"use client";

// Хранилище на пульте: что в нём сейчас, что оно принесло и что собирается
// сделать в ближайшие сутки — и правило, по которому оно это делает.

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { saveStorageRule } from "@/app/[locale]/me/listing/[companyId]/assets/actions";

export type StoragePanelStep = {
  at: string;
  price: number;
  action: "charge" | "hold" | "discharge";
  kwh: number;
  socKwh: number;
};

export type StoragePanelData = {
  assetId: string;
  currency: string;
  planOn: boolean;
  chargeBelowPrice: number | null;
  dischargeAbovePrice: number | null;
  maxSocPct: number;
  reserveSocPct: number;
  capacityKwh: number;
  storedKwh: number;
  socPct: number;
  releasableKwh: number;
  roomKwh: number;
  bankedKwh: number;
  releasedKwh: number;
  soldKwh: number;
  revenueNet: number;
  expectedProfit: number;
  chargeKwh: number;
  dischargeKwh: number;
  priceSource: "forecast" | "history" | "flat" | "none";
  steps: StoragePanelStep[];
};

export type StoragePanelLabels = {
  title: string;
  intro: string;
  stored: string;
  releasable: string;
  room: string;
  banked: string;
  released: string;
  revenue: string;
  expected: string;
  planOn: string;
  chargeBelow: string;
  dischargeAbove: string;
  maxSoc: string;
  save: string;
  saving: string;
  saved: string;
  planTitle: string;
  hour: string;
  price: string;
  action: string;
  kwh: string;
  soc: string;
  noPlan: string;
  source: Record<string, string>;
  actions: Record<string, string>;
};

export function StoragePanel({
  data,
  labels,
}: {
  data: StoragePanelData;
  labels: StoragePanelLabels;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [planOn, setPlanOn] = useState(data.planOn);
  const [saved, setSaved] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const numberOrNull = (value: FormDataEntryValue | null) => {
    const text = String(value ?? "").trim().replace(",", ".");
    return text === "" ? null : Number(text);
  };

  async function onSubmit(formData: FormData) {
    setFormError(null);
    setSaved(false);
    const result = await saveStorageRule(data.assetId, {
      storagePlanOn: planOn,
      chargeBelowPrice: numberOrNull(formData.get("chargeBelowPrice")),
      dischargeAbovePrice: numberOrNull(formData.get("dischargeAbovePrice")),
      maxSocPct: Number(formData.get("maxSocPct") ?? 100),
    });
    if (!result.ok) {
      setFormError(result.formError ?? Object.values(result.fieldErrors ?? {})[0] ?? null);
      return;
    }
    setSaved(true);
    startTransition(() => router.refresh());
  }

  const hour = (iso: string) => iso.slice(11, 16);

  return (
    <div data-testid="storage-panel">
      <h2 className="mb-1 text-[16px] font-semibold">{labels.title}</h2>
      <p className="mb-4 max-w-[80ch] text-[13px] text-muted">{labels.intro}</p>

      <div className="mb-6 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Figure
          label={labels.stored}
          value={`${data.storedKwh.toFixed(3)}`}
          unit={`kWh · ${data.socPct}%`}
        />
        <Figure label={labels.releasable} value={data.releasableKwh.toFixed(3)} unit="kWh" />
        <Figure label={labels.room} value={data.roomKwh.toFixed(3)} unit="kWh" />
        <Figure
          label={labels.expected}
          value={data.expectedProfit.toFixed(2)}
          unit={data.currency}
        />
        <Figure label={labels.banked} value={data.bankedKwh.toFixed(3)} unit="kWh" />
        <Figure label={labels.released} value={data.releasedKwh.toFixed(3)} unit="kWh" />
        <Figure
          label={labels.revenue}
          value={data.revenueNet.toFixed(2)}
          unit={data.currency}
        />
      </div>

      <form action={onSubmit} className="mb-8 max-w-[44rem]">
        <label className="mb-4 flex items-center gap-2 text-[13px]">
          <input
            type="checkbox"
            checked={planOn}
            onChange={(e) => setPlanOn(e.target.checked)}
            className="h-4 w-4"
          />
          <span>{labels.planOn}</span>
        </label>

        <div className="mb-4 grid grid-cols-1 gap-4 md:grid-cols-3">
          <label className="block text-[13px]">
            <span className="mb-1 block text-muted">
              {labels.chargeBelow}, {data.currency}/kWh
            </span>
            <input
              name="chargeBelowPrice"
              inputMode="decimal"
              defaultValue={data.chargeBelowPrice ?? ""}
              className="num w-full rounded border border-hairline bg-transparent px-3 py-2"
            />
          </label>
          <label className="block text-[13px]">
            <span className="mb-1 block text-muted">
              {labels.dischargeAbove}, {data.currency}/kWh
            </span>
            <input
              name="dischargeAbovePrice"
              inputMode="decimal"
              defaultValue={data.dischargeAbovePrice ?? ""}
              className="num w-full rounded border border-hairline bg-transparent px-3 py-2"
            />
          </label>
          <label className="block text-[13px]">
            <span className="mb-1 block text-muted">{labels.maxSoc}, %</span>
            <input
              name="maxSocPct"
              inputMode="numeric"
              defaultValue={data.maxSocPct}
              className="num w-full rounded border border-hairline bg-transparent px-3 py-2"
            />
          </label>
        </div>

        {formError && <p className="mb-3 text-[13px] text-red-400">{formError}</p>}

        <div className="flex items-center gap-3">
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

      <h3 className="mb-2 text-[14px] font-semibold">{labels.planTitle}</h3>
      <p className="mb-3 text-[12px] text-muted">{labels.source[data.priceSource]}</p>

      {data.steps.length === 0 ? (
        <p className="text-[13px] text-muted">{labels.noPlan}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[32rem] text-[13px]" data-testid="storage-plan">
            <thead>
              <tr className="border-b border-hairline text-left text-[11px] uppercase tracking-[0.14em] text-muted">
                <th className="py-2 pr-4">{labels.hour}</th>
                <th className="py-2 pr-4">{labels.price}</th>
                <th className="py-2 pr-4">{labels.action}</th>
                <th className="py-2 pr-4">{labels.kwh}</th>
                <th className="py-2">{labels.soc}</th>
              </tr>
            </thead>
            <tbody>
              {data.steps.map((step) => (
                <tr key={step.at} className="border-b border-hairline">
                  <td className="num py-2 pr-4">{hour(step.at)}</td>
                  <td className="num py-2 pr-4">{step.price.toFixed(4)}</td>
                  <td
                    className={`py-2 pr-4 ${
                      step.action === "discharge"
                        ? "text-emerald-400"
                        : step.action === "charge"
                          ? "text-sky-400"
                          : "text-muted"
                    }`}
                  >
                    {labels.actions[step.action]}
                  </td>
                  <td className="num py-2 pr-4">{step.kwh > 0 ? step.kwh.toFixed(3) : "—"}</td>
                  <td className="num py-2">{step.socKwh.toFixed(3)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function Figure({ label, value, unit }: { label: string; value: string; unit: string }) {
  return (
    <div className="rounded border border-hairline p-3">
      <div className="text-[11px] uppercase tracking-[0.14em] text-muted">{label}</div>
      <div className="num mt-1 text-[16px]">
        {value}
        <span className="ml-1 text-[12px] text-muted">{unit}</span>
      </div>
    </div>
  );
}
