"use client";

// Форма лота: зона, сутки, два часа, объём и цена. Часы — выбор из суток, а не
// строка времени: окно должно лечь на интервалы зоны, и выбор из списка не
// даёт промахнуться на двадцать минут.

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { createLotAction } from "@/app/[locale]/me/lots/actions";

export type LotFormZone = {
  zoneId: string;
  code: string;
  name: string;
  currency: string;
  usableKwh: number;
};

export function LotForm({
  zones,
  labels,
}: {
  zones: LotFormZone[];
  labels: {
    intro: string;
    zone: string;
    date: string;
    fromHour: string;
    toHour: string;
    volume: string;
    price: string;
    submit: string;
    sending: string;
    usable: string;
  };
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [zoneId, setZoneId] = useState(zones[0]?.zoneId ?? "");

  // Завтрашняя дата считается один раз: вызов часов прямо в рисовании делает
  // значение поля непредсказуемым при каждом перерисовывании.
  const [tomorrow] = useState(
    () => new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
  );
  const zone = zones.find((z) => z.zoneId === zoneId) ?? zones[0];

  const field =
    "w-full rounded-md border border-hairline bg-card px-3 py-2 text-[15px] focus:outline-none focus:ring-1 focus:ring-accent";
  const label = "block text-[13px] text-muted";

  async function onSubmit(formData: FormData) {
    setError(null);
    setBusy(true);
    const result = await createLotAction({
      zoneId: String(formData.get("zoneId") ?? ""),
      date: String(formData.get("date") ?? ""),
      fromHour: Number(formData.get("fromHour") ?? "0"),
      toHour: Number(formData.get("toHour") ?? "0"),
      offeredKwh: Number(formData.get("offeredKwh") ?? "0"),
      pricePerKwh: Number(formData.get("pricePerKwh") ?? "0"),
    });
    setBusy(false);
    if (!result.ok) {
      setError(result.formError);
      return;
    }
    startTransition(() => router.refresh());
  }

  return (
    <form
      action={onSubmit}
      data-testid="lot-form"
      className="rounded-lg border border-hairline bg-card p-6 max-w-2xl space-y-4"
    >
      <p className="text-[13px] text-muted font-light">{labels.intro}</p>

      <div>
        <label className={label} htmlFor="lot-zone">
          {labels.zone}
        </label>
        <select
          id="lot-zone"
          name="zoneId"
          value={zoneId}
          onChange={(e) => setZoneId(e.target.value)}
          className={`${field} mt-1`}
        >
          {zones.map((z) => (
            <option key={z.zoneId} value={z.zoneId}>
              {z.code} — {z.name}
            </option>
          ))}
        </select>
        {zone ? (
          <p className="num mt-1 text-[12px] text-muted">
            {labels.usable}: {zone.usableKwh} kWh
          </p>
        ) : null}
      </div>

      <div className="grid grid-cols-3 gap-3">
        <div className="col-span-3 sm:col-span-1">
          <label className={label} htmlFor="lot-date">
            {labels.date}
          </label>
          <input
            id="lot-date"
            type="date"
            name="date"
            defaultValue={tomorrow}
            className={`${field} num mt-1`}
          />
        </div>
        <div>
          <label className={label} htmlFor="lot-from">
            {labels.fromHour}
          </label>
          <select id="lot-from" name="fromHour" defaultValue="18" className={`${field} num mt-1`}>
            {Array.from({ length: 24 }, (_, h) => (
              <option key={h} value={h}>
                {String(h).padStart(2, "0")}:00
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className={label} htmlFor="lot-to">
            {labels.toHour}
          </label>
          <select id="lot-to" name="toHour" defaultValue="21" className={`${field} num mt-1`}>
            {Array.from({ length: 24 }, (_, h) => h + 1).map((h) => (
              <option key={h} value={h}>
                {String(h).padStart(2, "0")}:00
              </option>
            ))}
          </select>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className={label} htmlFor="lot-volume">
            {labels.volume}
          </label>
          <input
            id="lot-volume"
            type="number"
            name="offeredKwh"
            min={0.1}
            step={0.1}
            defaultValue={zone ? Math.max(1, Math.floor(zone.usableKwh)) : 1}
            className={`${field} num mt-1`}
          />
        </div>
        <div>
          <label className={label} htmlFor="lot-price">
            {labels.price} {zone ? `(${zone.currency})` : ""}
          </label>
          <input
            id="lot-price"
            type="number"
            name="pricePerKwh"
            min={0.0001}
            step={0.01}
            defaultValue={0.3}
            className={`${field} num mt-1`}
          />
        </div>
      </div>

      {error ? <p className="text-down text-[13px]">{error}</p> : null}

      <button
        type="submit"
        disabled={busy || pending}
        className="rounded-full bg-accent px-5 py-2 text-[14px] text-bg disabled:opacity-60"
      >
        {busy ? labels.sending : labels.submit}
      </button>
    </form>
  );
}
