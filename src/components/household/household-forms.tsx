"use client";

// Две формы кабинета дома: завести дом и добавить объект (панели, хранилище).

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import {
  addHouseholdAssetAction,
  registerHouseholdAction,
} from "@/app/[locale]/me/household/actions";

const numberOrNull = (value: FormDataEntryValue | null) => {
  const text = String(value ?? "").trim().replace(",", ".");
  return text === "" ? null : Number(text);
};

export type RegisterLabels = {
  title: string;
  intro: string;
  label: string;
  labelHint: string;
  country: string;
  address: string;
  latitude: string;
  longitude: string;
  zone: string;
  submit: string;
  saving: string;
};

export function RegisterHouseholdForm({
  zones,
  labels,
}: {
  zones: { id: string; code: string; name: string; country: string }[];
  labels: RegisterLabels;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [formError, setFormError] = useState<string | null>(null);

  async function onSubmit(formData: FormData) {
    setFormError(null);
    const zoneId = String(formData.get("gridZoneId") ?? "");
    const zone = zones.find((z) => z.id === zoneId);
    const result = await registerHouseholdAction({
      label: String(formData.get("label") ?? ""),
      // Страна дома — страна его торговой зоны: две разные страны в одной
      // карточке означали бы дом, который не в своей сети.
      country: zone?.country ?? "",
      address: String(formData.get("address") ?? ""),
      latitude: numberOrNull(formData.get("latitude")),
      longitude: numberOrNull(formData.get("longitude")),
      gridZoneId: zoneId,
    });
    if (!result.ok) {
      setFormError(result.formError);
      return;
    }
    startTransition(() => router.refresh());
  }

  return (
    <form action={onSubmit} className="max-w-[40rem]" data-testid="household-register">
      <h2 className="mb-1 text-[18px] font-semibold">{labels.title}</h2>
      <p className="mb-5 text-[13px] text-muted">{labels.intro}</p>

      <label className="mb-4 block text-[13px]">
        <span className="mb-1 block text-muted">{labels.label}</span>
        <input
          name="label"
          required
          placeholder={labels.labelHint}
          className="w-full rounded border border-hairline bg-transparent px-3 py-2"
        />
      </label>

      <label className="mb-4 block text-[13px]">
        <span className="mb-1 block text-muted">{labels.address}</span>
        <input
          name="address"
          required
          className="w-full rounded border border-hairline bg-transparent px-3 py-2"
        />
      </label>

      <label className="mb-4 block text-[13px]">
        <span className="mb-1 block text-muted">{labels.zone}</span>
        <select
          name="gridZoneId"
          required
          className="w-full rounded border border-hairline bg-transparent px-3 py-2"
        >
          {zones.map((zone) => (
            <option key={zone.id} value={zone.id}>
              {zone.code} · {zone.name}
            </option>
          ))}
        </select>
      </label>

      <div className="mb-5 grid grid-cols-2 gap-4">
        <label className="block text-[13px]">
          <span className="mb-1 block text-muted">{labels.latitude}</span>
          <input
            name="latitude"
            inputMode="decimal"
            className="num w-full rounded border border-hairline bg-transparent px-3 py-2"
          />
        </label>
        <label className="block text-[13px]">
          <span className="mb-1 block text-muted">{labels.longitude}</span>
          <input
            name="longitude"
            inputMode="decimal"
            className="num w-full rounded border border-hairline bg-transparent px-3 py-2"
          />
        </label>
      </div>

      {formError && <p className="mb-3 text-[13px] text-red-400">{formError}</p>}

      <button
        type="submit"
        disabled={pending}
        className="rounded border border-accent px-4 py-2 text-sm text-accent hover:bg-accent/10 disabled:opacity-50"
      >
        {pending ? labels.saving : labels.submit}
      </button>
    </form>
  );
}

export type AssetLabels = {
  title: string;
  kind: string;
  name: string;
  capacityKw: string;
  storageKwh: string;
  submit: string;
  saving: string;
  kindNames: Record<string, string>;
};

const KINDS = ["SOLAR", "STORAGE", "HOUSEHOLD"] as const;

export function AddHouseholdAssetForm({ labels }: { labels: AssetLabels }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [kind, setKind] = useState<(typeof KINDS)[number]>("SOLAR");
  const [formError, setFormError] = useState<string | null>(null);

  async function onSubmit(formData: FormData) {
    setFormError(null);
    const result = await addHouseholdAssetAction({
      kind,
      name: String(formData.get("name") ?? ""),
      capacityKw: numberOrNull(formData.get("capacityKw")) ?? 0,
      storageKwh: kind === "STORAGE" ? numberOrNull(formData.get("storageKwh")) : null,
    });
    if (!result.ok) {
      setFormError(result.formError);
      return;
    }
    startTransition(() => router.refresh());
  }

  return (
    <form action={onSubmit} className="max-w-[40rem]" data-testid="household-asset">
      <h2 className="mb-4 text-[16px] font-semibold">{labels.title}</h2>

      <div className="mb-4 flex flex-wrap gap-3">
        {KINDS.map((option) => (
          <button
            key={option}
            type="button"
            onClick={() => setKind(option)}
            className={`rounded border px-3 py-1.5 text-[13px] ${
              kind === option
                ? "border-accent text-accent"
                : "border-hairline text-muted hover:text-foreground"
            }`}
          >
            {labels.kindNames[option] ?? option}
          </button>
        ))}
      </div>

      <label className="mb-4 block text-[13px]">
        <span className="mb-1 block text-muted">{labels.name}</span>
        <input
          name="name"
          required
          className="w-full rounded border border-hairline bg-transparent px-3 py-2"
        />
      </label>

      <div className="mb-5 grid grid-cols-2 gap-4">
        <label className="block text-[13px]">
          <span className="mb-1 block text-muted">{labels.capacityKw}</span>
          <input
            name="capacityKw"
            required
            inputMode="decimal"
            className="num w-full rounded border border-hairline bg-transparent px-3 py-2"
          />
        </label>
        {kind === "STORAGE" && (
          <label className="block text-[13px]">
            <span className="mb-1 block text-muted">{labels.storageKwh}</span>
            <input
              name="storageKwh"
              required
              inputMode="decimal"
              className="num w-full rounded border border-hairline bg-transparent px-3 py-2"
            />
          </label>
        )}
      </div>

      {formError && <p className="mb-3 text-[13px] text-red-400">{formError}</p>}

      <button
        type="submit"
        disabled={pending}
        className="rounded border border-accent px-4 py-2 text-sm text-accent hover:bg-accent/10 disabled:opacity-50"
      >
        {pending ? labels.saving : labels.submit}
      </button>
    </form>
  );
}
