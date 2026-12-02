"use client";

// §32.1 — «станции по пути … по введённому запасу хода».
//
// Начало маршрута берётся у телефона, когда он согласен его дать; иначе
// водитель вписывает его сам. Конец — название места или координаты. Запас
// хода вводится руками: заряд из машины — это §38 и API автопроизводителя,
// то есть не наше.

import { useState } from "react";

export type RouteStopView = {
  id: string;
  name: string;
  operatorName: string | null;
  city: string | null;
  priceFiat: number | null;
  priceTokens: number | null;
  currency: string;
  progressKm: number;
  detourKm: number;
  reachable: boolean;
};

export type RoutePlannerLabels = {
  intro: string;
  fromLabel: string;
  fromMine: string;
  fromPlaceholder: string;
  toLabel: string;
  toPlaceholder: string;
  rangeLabel: string;
  rangePlaceholder: string;
  rangeNote: string;
  connectorLabel: string;
  anyConnector: string;
  search: string;
  searching: string;
  noPlace: string;
  noLocation: string;
  failed: string;
  resultDistance: string;
  needsStop: string;
  noStopNeeded: string;
  recommended: string;
  unreachable: string;
  progress: string;
  detour: string;
  none: string;
  open: string;
};

const CONNECTORS = ["TYPE2", "CCS2", "CHADEMO", "SCHUKO", "TESLA", "GB_T"];

export function RoutePlanner({
  locale,
  labels,
}: {
  locale: string;
  labels: RoutePlannerLabels;
}) {
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [range, setRange] = useState("");
  const [connector, setConnector] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [plan, setPlan] = useState<{
    distanceKm: number;
    needsStop: boolean;
    recommendedId: string | null;
    toLabel: string | null;
    stops: RouteStopView[];
  } | null>(null);

  const field =
    "w-full rounded-md border border-hairline bg-card px-3 py-2 text-[15px] focus:outline-none focus:ring-1 focus:ring-accent";

  function useMyLocation() {
    setError(null);
    if (!navigator.geolocation) {
      setError(labels.noLocation);
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) =>
        setFrom(
          `${position.coords.latitude.toFixed(5)}, ${position.coords.longitude.toFixed(5)}`,
        ),
      () => setError(labels.noLocation),
      { timeout: 10_000 },
    );
  }

  async function search() {
    setError(null);
    setPlan(null);
    const parts = from.split(/[, ]+/).map(Number);
    if (parts.length !== 2 || !parts.every(Number.isFinite)) {
      setError(labels.noLocation);
      return;
    }
    setPending(true);
    try {
      const answer = await fetch("/api/v1/routes/plan", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          from: { lat: parts[0], lng: parts[1] },
          toQuery: to.trim(),
          rangeKm: range.trim() === "" ? null : Number(range.replace(",", ".")),
          connector: connector === "" ? null : connector,
        }),
      });
      if (answer.status === 404) {
        setError(labels.noPlace);
        return;
      }
      if (!answer.ok) {
        setError(labels.failed);
        return;
      }
      const body = await answer.json();
      setPlan({
        distanceKm: body.distanceKm,
        needsStop: body.needsStop,
        recommendedId: body.recommendedId,
        toLabel: body.to?.label ?? null,
        stops: body.stops as RouteStopView[],
      });
    } catch {
      setError(labels.failed);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="mt-4 space-y-5" data-testid="route-planner">
      <p className="text-[13px] text-muted">{labels.intro}</p>

      <div className="space-y-2">
        <label htmlFor="route-from" className="block text-[12px] uppercase tracking-[0.14em] text-muted">
          {labels.fromLabel}
        </label>
        <input
          id="route-from"
          name="from"
          value={from}
          onChange={(e) => setFrom(e.target.value)}
          placeholder={labels.fromPlaceholder}
          className={`${field} num`}
        />
        <button
          type="button"
          onClick={useMyLocation}
          className="min-h-[44px] text-[13px] text-accent underline"
        >
          {labels.fromMine}
        </button>
      </div>

      <div className="space-y-2">
        <label htmlFor="route-to" className="block text-[12px] uppercase tracking-[0.14em] text-muted">
          {labels.toLabel}
        </label>
        <input
          id="route-to"
          name="to"
          value={to}
          onChange={(e) => setTo(e.target.value)}
          placeholder={labels.toPlaceholder}
          className={field}
        />
      </div>

      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor="route-range" className="block text-[12px] uppercase tracking-[0.14em] text-muted">
            {labels.rangeLabel}
          </label>
          <input
            id="route-range"
            name="rangeKm"
            inputMode="numeric"
            value={range}
            onChange={(e) => setRange(e.target.value)}
            placeholder={labels.rangePlaceholder}
            className={`${field} num mt-2`}
          />
        </div>
        <div>
          <label htmlFor="route-connector" className="block text-[12px] uppercase tracking-[0.14em] text-muted">
            {labels.connectorLabel}
          </label>
          <select
            id="route-connector"
            value={connector}
            onChange={(e) => setConnector(e.target.value)}
            className={`${field} mt-2`}
          >
            <option value="">{labels.anyConnector}</option>
            {CONNECTORS.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
      </div>
      <p className="text-[12px] text-muted">{labels.rangeNote}</p>

      <button
        type="button"
        onClick={search}
        disabled={pending || to.trim() === "" || from.trim() === ""}
        className="w-full min-h-[48px] rounded-full bg-accent text-accent-foreground font-semibold uppercase tracking-[0.18em] text-[13px] disabled:opacity-60"
      >
        {pending ? labels.searching : labels.search}
      </button>

      {error && <p className="text-[13px] text-down">{error}</p>}

      {plan && (
        <div className="space-y-3" data-testid="route-result">
          <p className="text-[14px]">
            {plan.toLabel && <b>{plan.toLabel}</b>}{" "}
            <span className="num">
              {labels.resultDistance.replace("{km}", String(plan.distanceKm))}
            </span>
          </p>
          <p className={`text-[13px] ${plan.needsStop ? "text-down" : "text-muted"}`}>
            {plan.needsStop ? labels.needsStop : labels.noStopNeeded}
          </p>

          {plan.stops.length === 0 && <p className="text-[13px] text-muted">{labels.none}</p>}

          <ul className="divide-y divide-hairline rounded-lg border border-hairline bg-card">
            {plan.stops.map((stop) => (
              <li key={stop.id} className="px-4 py-3" data-reachable={stop.reachable}>
                <div className="flex items-baseline justify-between gap-2">
                  <span className="text-[15px]">{stop.name}</span>
                  {stop.id === plan.recommendedId && (
                    <span className="text-[11px] uppercase tracking-[0.14em] text-accent">
                      {labels.recommended}
                    </span>
                  )}
                </div>
                <div className="mt-1 text-[12px] text-muted">
                  {stop.operatorName && <>{stop.operatorName} · </>}
                  {stop.city && <>{stop.city} · </>}
                  <span className="num">
                    {labels.progress.replace("{km}", String(stop.progressKm))}
                  </span>
                  {stop.detourKm > 0.5 && (
                    <>
                      {" · "}
                      <span className="num">
                        {labels.detour.replace("{km}", String(stop.detourKm))}
                      </span>
                    </>
                  )}
                  {stop.priceFiat != null && (
                    <>
                      {" · "}
                      <span className="num">
                        {stop.priceFiat.toFixed(2)} {stop.currency}
                      </span>
                    </>
                  )}
                  {!stop.reachable && (
                    <>
                      {" · "}
                      <span className="text-down">{labels.unreachable}</span>
                    </>
                  )}
                </div>
                <a
                  href={`/${locale}/app/map?open=${stop.id}`}
                  className="mt-2 inline-flex min-h-[44px] items-center text-[13px] text-accent underline"
                >
                  {labels.open}
                </a>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
