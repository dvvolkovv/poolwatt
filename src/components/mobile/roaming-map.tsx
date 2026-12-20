"use client";

// Экран 1 единого ТЗ — карта станций партнёров, пришедших из роумингового
// хаба. Отдельный экран от карты своих пунктов (§27) нарочно: источник другой,
// статус приходит от чужого оператора, и зарядка на такой станции идёт через
// хаб, а не через наш пульт. Смешать их в одной карте значило бы смешать и
// две разные правды о доступности.
//
// Стиль основы и кластеризация — те же, что на карте пунктов: два экрана
// должны выглядеть одной системой. Мини-карточки здесь нет: у чужой станции
// карточка полная (фото, часы, разъёмы, тариф), и открывается она страницей.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import {
  activeFilterCount,
  toQuery,
  type DriverFilters,
} from "@/lib/emsp/driver-filters";
import type { DriverMapLocation } from "@/lib/emsp/driver-catalogue";
import { pinStateOf } from "@/lib/emsp/map-pins";
import { createMeLayer, type MeLayer } from "@/components/navigator/me-layer";
import type { MeFix } from "@/lib/navigator/me-position";
import { RoamingFilterSheet, type RoamingFilterLabels } from "./roaming-filter-sheet";
import { mapCountLabel } from "./roaming-map-age";

const STYLE = "https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json";

/** Первая торговая зона — Словакия, как и на карте своих пунктов. */
const FALLBACK_CENTER: [number, number] = [17.1077, 48.1486];
const FALLBACK_ZOOM = 10;

const FETCH_DEBOUNCE_MS = 600;

/** Статусы хаба обновляются не реже раза в минуту — требование ТЗ к UI. */
const REFRESH_MS = 60_000;

export type RoamingMapLabels = RoamingFilterLabels & {
  empty: string;
  loading: string;
  found: string;
  closed: string;
  locate: string;
  /** «Обновлено N мин назад» — метка последних данных при потере связи. */
  updatedAgo: string;
};

/**
 * Как часто пересчитывается возраст последних данных. Возраст написан
 * минутами, поэтому полминуты хватает; без стрелки метка появлялась бы только
 * при следующем движении карты, то есть ровно тогда, когда водитель уже
 * поверил вчерашним пинам.
 */
const AGE_TICK_MS = 30_000;

type Props = {
  locale: string;
  initialFilters: DriverFilters;
  initialLocations: DriverMapLocation[];
  closed: boolean;
  plwtOpen: boolean;
  labels: RoamingMapLabels;
};

function toFeatures(locations: DriverMapLocation[]): GeoJSON.FeatureCollection {
  return {
    type: "FeatureCollection",
    features: locations.map((l) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [l.lng, l.lat] },
      properties: { locationRowId: l.id, pin: pinStateOf(l) },
    })),
  };
}

export function RoamingMap({
  locale,
  initialFilters,
  initialLocations,
  closed,
  plwtOpen,
  labels,
}: Props) {
  const router = useRouter();
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const styleReady = useRef(false);
  const meLayerRef = useRef<MeLayer | null>(null);

  const [locations, setLocations] = useState<DriverMapLocation[]>(initialLocations);
  const [filters, setFilters] = useState<DriverFilters>(initialFilters);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [here, setHere] = useState<MeFix | null>(null);

  // Время последних данных. Первый кадр приходит с сервера вместе со
  // страницей, поэтому он и есть первый удачный ответ. При закрытом гейте
  // возраста нет вовсе: стареть нечему, и о причине говорит подпись сверху.
  const [lastOkAt, setLastOkAt] = useState<Date | null>(() => (closed ? null : new Date()));
  // Стрелка, которая заставляет подпись стареть сама.
  const [ageTick, setAgeTick] = useState(0);

  const filtersRef = useRef(filters);
  useEffect(() => {
    filtersRef.current = filters;
  }, [filters]);

  useEffect(() => {
    if (closed) return;
    const tick = setInterval(() => setAgeTick((n) => n + 1), AGE_TICK_MS);
    return () => clearInterval(tick);
  }, [closed]);

  const inflight = useRef<AbortController | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const runFetch = useCallback(async () => {
    // Закрытый гейт: спрашивать нечего, и экран уже сказал, чего ждёт.
    if (closed) return;
    const map = mapRef.current;
    const bounds = map?.getBounds();
    if (!map || !bounds) return;

    const sw = bounds.getSouthWest();
    const ne = bounds.getNorthEast();

    inflight.current?.abort();
    const ac = new AbortController();
    inflight.current = ac;
    setLoading(true);
    try {
      const params = new URLSearchParams({
        bbox: [sw.lng, sw.lat, ne.lng, ne.lat].map((x) => x.toFixed(5)).join(","),
      });
      const query = toQuery(filtersRef.current);
      const res = await fetch(`/api/v1/charging/locations?${params}${query ? `&${query}` : ""}`, {
        signal: ac.signal,
      });
      if (!res.ok) return;
      const body = (await res.json()) as { locations: DriverMapLocation[] };
      setLocations(body.locations);
      setLastOkAt(new Date());
    } catch (e) {
      // Отказ сети экран не ломает: последние пины остаются на месте.
      if ((e as Error).name !== "AbortError") console.error("[roaming-map] fetch failed", e);
    } finally {
      if (inflight.current === ac) {
        inflight.current = null;
        setLoading(false);
      }
    }
  }, [closed]);

  const schedule = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(runFetch, FETCH_DEBOUNCE_MS);
  }, [runFetch]);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = new maplibregl.Map({
      container: containerRef.current,
      style: STYLE,
      center: FALLBACK_CENTER,
      zoom: FALLBACK_ZOOM,
      attributionControl: { compact: true },
    });
    mapRef.current = map;
    meLayerRef.current = createMeLayer(map);

    map.on("load", () => {
      map.addSource("roaming", {
        type: "geojson",
        data: toFeatures(initialLocations),
        cluster: true,
        clusterRadius: 50,
        clusterMaxZoom: 12,
      });

      map.addLayer({
        id: "roaming-clusters",
        type: "circle",
        source: "roaming",
        filter: ["has", "point_count"],
        paint: {
          "circle-color": "#2563eb",
          "circle-opacity": 0.85,
          "circle-radius": ["step", ["get", "point_count"], 16, 10, 20, 50, 26],
          "circle-stroke-width": 2,
          "circle-stroke-color": "#0b0f14",
        },
      });
      map.addLayer({
        id: "roaming-cluster-count",
        type: "symbol",
        source: "roaming",
        filter: ["has", "point_count"],
        layout: { "text-field": ["get", "point_count_abbreviated"], "text-size": 12 },
        paint: { "text-color": "#ffffff" },
      });
      map.addLayer({
        id: "roaming-pin",
        type: "circle",
        source: "roaming",
        filter: ["!", ["has", "point_count"]],
        paint: {
          "circle-radius": 10,
          "circle-color": [
            "match",
            ["get", "pin"],
            "FREE",
            "#10b981",
            "BUSY",
            "#f5b400",
            "UNAVAILABLE",
            "#f87171",
            "PRICE_UNKNOWN",
            "#64748b",
            "#94a3b8",
          ],
          "circle-stroke-width": 2,
          "circle-stroke-color": "#0b0f14",
        },
      });

      styleReady.current = true;
      runFetch();
    });

    map.on("click", "roaming-clusters", (e) => {
      const feature = map.queryRenderedFeatures(e.point, { layers: ["roaming-clusters"] })[0];
      const clusterId = feature?.properties?.cluster_id;
      if (clusterId == null) return;
      const source = map.getSource("roaming") as maplibregl.GeoJSONSource;
      source.getClusterExpansionZoom(clusterId).then((zoom) => {
        const geom = feature.geometry as GeoJSON.Point;
        map.easeTo({ center: geom.coordinates as [number, number], zoom });
      });
    });

    map.on("click", "roaming-pin", (e) => {
      const feature = map.queryRenderedFeatures(e.point, { layers: ["roaming-pin"] })[0];
      const id = feature?.properties?.locationRowId as string | undefined;
      if (id) router.push(`/${locale}/app/roaming/l/${id}`);
    });

    map.on("moveend", schedule);

    return () => {
      if (timer.current) clearTimeout(timer.current);
      inflight.current?.abort();
      meLayerRef.current?.remove();
      meLayerRef.current = null;
      map.remove();
      mapRef.current = null;
      styleReady.current = false;
    };
    // Карта поднимается один раз; дальше ею управляют эффекты ниже.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    meLayerRef.current?.update(here);
  }, [here]);

  useEffect(() => {
    const map = mapRef.current;
    if (!map || !styleReady.current) return;
    const source = map.getSource("roaming") as maplibregl.GeoJSONSource | undefined;
    source?.setData(toFeatures(locations));
  }, [locations]);

  // Статусы чужих разъёмов живут секундами: раз в минуту карта переспрашивает
  // сама, даже если водитель её не двигал.
  useEffect(() => {
    if (closed) return;
    const id = setInterval(runFetch, REFRESH_MS);
    return () => clearInterval(id);
  }, [closed, runFetch]);

  useEffect(() => {
    const query = toQuery(filters);
    const url = query ? `${window.location.pathname}?${query}` : window.location.pathname;
    window.history.replaceState(null, "", url);
  }, [filters]);

  function applyFilters(next: DriverFilters) {
    setFilters(next);
    setSheetOpen(false);
    filtersRef.current = next;

    // Набор фильтров живёт в адресе — это и есть «сохранить» из ТЗ: найденный
    // вид должен быть ссылкой, которую можно отложить и отправить. Адрес
    // меняется историей браузера, а не переходом: перерисовывать страницу ради
    // строки запроса значило бы гасить карту, которую водитель только что
    // подвинул.
    const query = toQuery(next);
    window.history.replaceState(null, "", query ? `?${query}` : window.location.pathname);

    runFetch();
  }

  function locate() {
    if (!navigator.geolocation) return;
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const at: MeFix = {
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracyM: pos.coords.accuracy ?? null,
        };
        setHere(at);
        mapRef.current?.easeTo({ center: [at.lng, at.lat], zoom: 14 });
      },
      () => undefined,
      { enableHighAccuracy: true, timeout: 8_000, maximumAge: 60_000 },
    );
  }

  const count = useMemo(() => activeFilterCount(filters), [filters]);

  // Пересчитывается стрелкой: сама по себе подпись не стареет.
  const countLabel = useMemo(
    () =>
      mapCountLabel({
        loading,
        count: locations.length,
        lastOkAt,
        now: new Date(),
        labels,
      }),
    // ageTick — не данные, а повод пересчитать возраст.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [loading, locations.length, lastOkAt, labels, ageTick],
  );

  return (
    <div className="relative h-full w-full overflow-hidden">
      <div ref={containerRef} className="h-full w-full" data-testid="roaming-map" />

      <div className="pointer-events-none absolute inset-x-0 top-0 z-20 p-3">
        <div className="pointer-events-auto flex items-center gap-2">
          <button
            type="button"
            onClick={() => setSheetOpen(true)}
            data-testid="roaming-filters"
            className="rounded-full border border-hairline bg-card/95 px-4 py-2 text-[13px] backdrop-blur-sm"
          >
            {labels.filters}
            {count > 0 && <span className="num ml-1.5 text-accent">{count}</span>}
          </button>
          <button
            type="button"
            onClick={locate}
            className="rounded-full border border-hairline bg-card/95 px-4 py-2 text-[13px] backdrop-blur-sm"
          >
            {labels.locate}
          </button>
          <span
            className="rounded-full bg-card/95 px-3 py-2 text-[12px] text-muted backdrop-blur-sm"
            data-testid="roaming-map-count"
          >
            {countLabel}
          </span>
        </div>

        {!loading && locations.length === 0 && (
          <p
            className="pointer-events-auto mt-2 rounded-lg bg-card/95 px-3 py-2 text-[12px] leading-snug text-muted backdrop-blur-sm"
            data-testid="roaming-map-empty"
          >
            {closed ? labels.closed : labels.empty}
          </p>
        )}
      </div>

      {sheetOpen && (
        <RoamingFilterSheet
          initial={filters}
          labels={labels}
          plwtOpen={plwtOpen}
          onApply={applyFilters}
          onClose={() => setSheetOpen(false)}
        />
      )}
    </div>
  );
}
