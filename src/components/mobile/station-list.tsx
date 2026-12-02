"use client";

// §27 «Карта и список пунктов» — список, который видно сразу после нажатия
// «Зарядиться».
//
// Владелец 2026-12-02: «когда мы заходим в кабинет, если мы нажимаем
// кнопочку „зарядиться“, то мы сразу же видим список зарядных станций. И
// если мы нажимаем, то этот список формируется из ближайших, которые нас
// окружают».
//
// Как список успевает появиться сразу:
//
//  1. Геолокация спрашивается первой; пока её нет, список строится вокруг
//     последнего известного места (оно лежит в localStorage) — пустой экран
//     не показывается.
//  2. Первый запрос идёт с `fast=1`: только наши пункты, они в нашей базе,
//     это миллисекунды. Полный ответ (вместе с пинами OpenStreetMap)
//     приходит следом и дополняет список.
//  3. Занятость после этого обновляет себя сама раз в минуту отдельным
//     коротким запросом с ETag (`use-availability.ts`), а не перекачкой всей
//     выдачи.
//
// Свои пункты идут первыми при равном расстоянии: только у них есть разъём,
// который можно обещать, и цена, которую мы знаем.

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import type { ChargerStation } from "@/lib/chargers";
import { ACTION_TILE_CLASS } from "./mobile-board";
import { RouteSheet, type RouteLabels } from "@/components/route-sheet";
import { useAvailability } from "./use-availability";

export type StationListLabels = {
  nearby: string;
  loading: string;
  empty: string;
  locate: string;
  locateDenied: string;
  charge: string;
  details: string;
  claim: string;
  freeOf: string;
  priceTokens: string;
  crypto: string;
  foreignPin: string;
  km: string;
  pointType: Record<string, string>;
  availability: Record<string, string>;
};

/** Полградуса вокруг — примерно 50 км по широте: это и есть «рядом». */
const SPAN = 0.5;
const SHOW = 25;
const LAST_PLACE_KEY = "poolwatt:last-place";
/** Первая торговая зона из предложения владельцу — Словакия. */
const FALLBACK: Place = { lat: 48.1486, lng: 17.1077, exact: false };

type Place = { lat: number; lng: number; exact: boolean };

const AVAILABILITY_CLASS: Record<string, string> = {
  FREE: "text-up",
  BUSY: "text-amber-500",
  BOOKED: "text-accent",
  OUT_OF_SERVICE: "text-down",
  UNKNOWN: "text-muted",
};

export function metres(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  const R = 6_371_000;
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const lat1 = (a.lat * Math.PI) / 180;
  const lat2 = (b.lat * Math.PI) / 180;
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function readLastPlace(): Place | null {
  try {
    const raw = localStorage.getItem(LAST_PLACE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { lat: number; lng: number };
    if (!Number.isFinite(parsed.lat) || !Number.isFinite(parsed.lng)) return null;
    return { lat: parsed.lat, lng: parsed.lng, exact: false };
  } catch {
    return null;
  }
}

export function StationList({
  locale,
  labels,
  routeLabels,
}: {
  locale: string;
  labels: StationListLabels;
  routeLabels: RouteLabels;
}) {
  const [place, setPlace] = useState<Place | null>(null);
  const [stations, setStations] = useState<ChargerStation[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [denied, setDenied] = useState(false);
  const inflight = useRef<AbortController | null>(null);

  // Место: последнее известное сразу, точное — когда разрешат.
  useEffect(() => {
    setPlace(readLastPlace() ?? FALLBACK);
    if (!navigator.geolocation) {
      setDenied(true);
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const at = { lat: pos.coords.latitude, lng: pos.coords.longitude };
        setPlace({ ...at, exact: true });
        try {
          localStorage.setItem(LAST_PLACE_KEY, JSON.stringify(at));
        } catch {
          // Приватный режим браузера — не повод ломать экран.
        }
      },
      () => setDenied(true),
      { timeout: 8_000, maximumAge: 60_000 },
    );
  }, []);

  useEffect(() => {
    if (!place) return;
    inflight.current?.abort();
    const ac = new AbortController();
    inflight.current = ac;
    setLoading(true);

    const base = new URLSearchParams({
      south: String(place.lat - SPAN),
      north: String(place.lat + SPAN),
      west: String(place.lng - SPAN),
      east: String(place.lng + SPAN),
    });
    if (place.exact) {
      base.set("atLat", place.lat.toFixed(5));
      base.set("atLng", place.lng.toFixed(5));
    }

    async function load() {
      try {
        // Быстро и только наши: список появляется прежде, чем Overpass
        // успеет ответить.
        const fast = await fetch(`/api/chargers?${base}&fast=1`, { signal: ac.signal });
        if (fast.ok) {
          setStations((await fast.json()) as ChargerStation[]);
          setLoading(false);
        }
        // Полный ответ приходит следом и дополняет список чужими пинами.
        const full = await fetch(`/api/chargers?${base}`, { signal: ac.signal });
        if (full.ok) setStations((await full.json()) as ChargerStation[]);
      } catch {
        // Отказ сети не ломает экран: зарядка начинается по QR, а не отсюда.
      } finally {
        if (inflight.current === ac) {
          inflight.current = null;
          setLoading(false);
        }
      }
    }
    void load();
    return () => ac.abort();
  }, [place]);

  const rows = useMemo(() => {
    if (!place || !stations) return [];
    return stations
      .map((s) => ({
        station: s,
        // Расстояние считает сервер, когда место точное; иначе считаем сами
        // от последнего известного.
        distanceM: s.distanceM ?? metres(place, { lat: s.lat, lng: s.lng }),
      }))
      .sort((a, b) => {
        if (Math.round(a.distanceM) !== Math.round(b.distanceM)) {
          return a.distanceM - b.distanceM;
        }
        // На равном расстоянии свой пункт идёт первым.
        return (b.station.poolwattPointId ? 1 : 0) - (a.station.poolwattPointId ? 1 : 0);
      })
      .slice(0, SHOW);
  }, [place, stations]);

  // Занятость обновляет себя сама, но только у своих пунктов: о чужом пине
  // мы ничего не знаем и придумывать не станем.
  const ids = useMemo(
    () =>
      rows
        .map((r) => r.station.poolwattPointId)
        .filter((id): id is string => Boolean(id)),
    [rows],
  );
  const live = useAvailability(ids);

  return (
    <section data-testid="station-list">
      <div className="mt-4 flex items-baseline justify-between">
        <h2 className="text-[12px] uppercase tracking-[0.16em] text-muted">
          {labels.nearby}
        </h2>
        {loading && (
          <span className="text-[12px] text-muted" data-testid="station-list-loading">
            {labels.loading}
          </span>
        )}
      </div>

      {denied && (
        <p className="mt-2 text-[12px] leading-snug text-muted" data-testid="list-denied">
          {labels.locateDenied}
        </p>
      )}

      {!loading && rows.length === 0 && (
        <p className="mt-3 text-[13px] text-muted" data-testid="station-list-empty">
          {labels.empty}
        </p>
      )}

      <ul className="mt-2 space-y-3">
        {rows.map(({ station, distanceM }) => (
          <StationCard
            key={station.id}
            locale={locale}
            station={station}
            distanceM={distanceM}
            live={station.poolwattPointId ? live[station.poolwattPointId] : undefined}
            labels={labels}
            routeLabels={routeLabels}
          />
        ))}
      </ul>
    </section>
  );
}

function StationCard({
  locale,
  station,
  distanceM,
  live,
  labels,
  routeLabels,
}: {
  locale: string;
  station: ChargerStation;
  distanceM: number;
  live?: { availability: string; free: number; total: number };
  labels: StationListLabels;
  routeLabels: RouteLabels;
}) {
  const ours = Boolean(station.poolwattPointId);
  const free =
    live?.free ??
    station.connections
      .filter((c) => c.availability === "FREE")
      .reduce((n, c) => n + c.quantity, 0);
  const total =
    live?.total ?? station.connections.reduce((n, c) => n + c.quantity, 0);
  const availability = live?.availability ?? rollUp(station);
  const takesCrypto = (station.paymentMethods ?? []).includes("CRYPTO");
  const cardHref = ours
    ? `/${locale}/app/c/${station.poolwattPointId}`
    : `/${locale}/c/${station.id}`;

  return (
    <li
      className="rounded-2xl border border-hairline bg-card p-4"
      data-testid="station-card"
      data-station={station.id}
    >
      <Link href={cardHref} prefetch={false} className="block">
        <div className="text-[11px] uppercase tracking-[0.16em] text-muted">
          {ours && station.pointType
            ? (labels.pointType[station.pointType] ?? station.pointType)
            : station.operator}
          {ours && (
            <>
              {" · "}
              <span className={AVAILABILITY_CLASS[availability]}>
                {labels.availability[availability] ?? availability}
              </span>
            </>
          )}
        </div>
        <h3 className="mt-1 text-[16px] font-semibold leading-tight">{station.title}</h3>
        <p className="mt-0.5 text-[13px] text-muted">
          {[station.address, station.city].filter(Boolean).join(", ")}
        </p>

        <div className="mt-2 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-[13px]">
          <span className="text-muted">
            <span className="num text-foreground">{(distanceM / 1000).toFixed(1)}</span>{" "}
            {labels.km}
          </span>
          {station.operatorPrice && (
            <span className="num text-foreground">
              {Number(station.operatorPrice.pricePerKwh).toFixed(3)}{" "}
              {station.operatorPrice.currency}/kWh
            </span>
          )}
          {station.priceTokens != null && (
            <span className="text-muted">
              <span className="num text-foreground">
                {station.priceTokens.toFixed(3)}
              </span>{" "}
              {labels.priceTokens}
            </span>
          )}
          {ours && total > 0 && (
            <span className="text-muted">
              <span className="num text-foreground">{free}</span> {labels.freeOf}{" "}
              <span className="num">{total}</span>
            </span>
          )}
          {takesCrypto && (
            <span
              className="rounded-full border border-accent/40 px-2 py-0.5 text-[11px] text-accent"
              data-testid="station-crypto"
            >
              {labels.crypto}
            </span>
          )}
        </div>

        {!ours && (
          <p className="mt-2 text-[12px] leading-snug text-muted">{labels.foreignPin}</p>
        )}
      </Link>

      {/* Правило владельца: кнопки — плитки, содержимое по центру. */}
      <div className="mt-3 grid grid-cols-3 gap-2">
        <RouteSheet
          lat={station.lat}
          lng={station.lng}
          name={station.title}
          labels={routeLabels}
          className={ACTION_TILE_CLASS}
        />
        {ours ? (
          <Link
            href={`/${locale}/app/charge/start?p=${station.poolwattPointId}`}
            prefetch={false}
            data-testid="card-charge"
            className={ACTION_TILE_CLASS}
          >
            {labels.charge}
          </Link>
        ) : (
          <Link
            href={`/${locale}/me/claim/STATION/${station.id}`}
            prefetch={false}
            data-testid="card-claim"
            className={ACTION_TILE_CLASS}
          >
            {labels.claim}
          </Link>
        )}
        <Link
          href={cardHref}
          prefetch={false}
          data-testid="card-details"
          className={ACTION_TILE_CLASS}
        >
          {labels.details}
        </Link>
      </div>
    </li>
  );
}

/** Доступность пункта — лучшее из его разъёмов: есть свободный — свободен. */
function rollUp(station: ChargerStation): string {
  const order = ["FREE", "BOOKED", "BUSY", "OUT_OF_SERVICE", "UNKNOWN"];
  const seen = new Set<string>(
    station.connections.map((c) => (c.availability ?? "UNKNOWN") as string),
  );
  return order.find((s) => seen.has(s)) ?? "UNKNOWN";
}
